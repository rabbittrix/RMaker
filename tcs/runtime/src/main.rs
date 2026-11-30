//! tcsrt - TCS runtime.
//!
//! Loads a `.tcsimg`, validates integrity and every instruction operand up
//! front, then executes it on a deterministic integer simulator. The result
//! (output vector + simulated cycle count) is a pure function of the image and
//! the input, which is what makes golden-output testing meaningful.
//!
//! Exit codes: 0 ok, 2 usage, 3 invalid/corrupt image, 4 runtime fault.

use sha2::{Digest, Sha256};
use std::{env, fs, process::ExitCode};

const MAGIC: &[u8; 8] = b"TCSIMG\0\x01";
const FORMAT_VERSION: u16 = 1;
const INSTR_BYTES: usize = 32;
const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug)]
enum Fault {
    Usage(String),
    Image(String),
    Run(String),
}

impl Fault {
    fn code(&self) -> u8 {
        match self {
            Fault::Usage(_) => 2,
            Fault::Image(_) => 3,
            Fault::Run(_) => 4,
        }
    }
    fn message(&self) -> &str {
        match self {
            Fault::Usage(m) | Fault::Image(m) | Fault::Run(m) => m,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Op {
    Halt,
    Dense,
    Relu,
    Argmax,
    DenseRelu,
    Add,
}

struct Program {
    image_id: String,
    input_buf: usize,
    output_buf: usize,
    sizes: Vec<usize>,
    code: Vec<(Op, [u32; 7])>,
    data: Vec<u8>,
}

fn u16le(b: &[u8], off: usize) -> Option<u16> {
    Some(u16::from_le_bytes(b.get(off..off + 2)?.try_into().ok()?))
}

fn u32le(b: &[u8], off: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(off..off + 4)?.try_into().ok()?))
}

fn bad(msg: impl Into<String>) -> Fault {
    Fault::Image(msg.into())
}

fn parse(raw: &[u8]) -> Result<Program, Fault> {
    if raw.len() < 48 {
        return Err(bad("image too short"));
    }
    if &raw[..8] != MAGIC {
        return Err(bad("bad magic"));
    }
    let body_end = raw.len() - 32;
    let digest = Sha256::digest(&raw[..body_end]);
    if digest.as_slice() != &raw[body_end..] {
        return Err(bad("checksum mismatch (image corrupted or tampered)"));
    }
    let version = u16le(raw, 8).ok_or_else(|| bad("truncated header"))?;
    if version != FORMAT_VERSION {
        return Err(bad(format!("unsupported format version {version}")));
    }
    let count = u32le(raw, 12).ok_or_else(|| bad("truncated header"))? as usize;
    if count > 16 {
        return Err(bad("too many sections"));
    }

    let (mut bufs, mut code_raw, mut data) = (None, None, None);
    for i in 0..count {
        let base = 16 + 12 * i;
        let tag = raw.get(base..base + 4).ok_or_else(|| bad("section table truncated"))?;
        let off = u32le(raw, base + 4).ok_or_else(|| bad("section table truncated"))? as usize;
        let len = u32le(raw, base + 8).ok_or_else(|| bad("section table truncated"))? as usize;
        let end = off.checked_add(len).ok_or_else(|| bad("section overflow"))?;
        if end > body_end {
            return Err(bad("section out of bounds"));
        }
        let body = &raw[off..end];
        match tag {
            b"BUFS" => bufs = Some(body),
            b"CODE" => code_raw = Some(body),
            b"DATA" => data = Some(body),
            _ => {}
        }
    }
    let bufs = bufs.ok_or_else(|| bad("missing BUFS section"))?;
    let code_raw = code_raw.ok_or_else(|| bad("missing CODE section"))?;
    let data = data.ok_or_else(|| bad("missing DATA section"))?;

    let input_buf = u32le(bufs, 0).ok_or_else(|| bad("BUFS truncated"))? as usize;
    let output_buf = u32le(bufs, 4).ok_or_else(|| bad("BUFS truncated"))? as usize;
    let n = u32le(bufs, 8).ok_or_else(|| bad("BUFS truncated"))? as usize;
    if n == 0 || n > 1 << 16 || bufs.len() < 12 + 4 * n {
        return Err(bad("invalid buffer table"));
    }
    let mut sizes = Vec::with_capacity(n);
    for i in 0..n {
        let s = u32le(bufs, 12 + 4 * i).unwrap() as usize;
        if s == 0 || s > 1 << 20 {
            return Err(bad("invalid buffer size"));
        }
        sizes.push(s);
    }
    if input_buf >= n || output_buf >= n {
        return Err(bad("input/output buffer index out of range"));
    }

    if code_raw.is_empty() || code_raw.len() % INSTR_BYTES != 0 {
        return Err(bad("CODE section is not a multiple of 32 bytes"));
    }
    let mut code = Vec::new();
    for (pc, chunk) in code_raw.chunks(INSTR_BYTES).enumerate() {
        let w = |i: usize| u32le(chunk, 4 * i).unwrap();
        let op = match w(0) {
            0xFF => Op::Halt,
            1 => Op::Dense,
            2 => Op::Relu,
            3 => Op::Argmax,
            4 => Op::DenseRelu,
            5 => Op::Add,
            other => return Err(bad(format!("illegal opcode 0x{other:02x} at pc {pc}"))),
        };
        let a = [w(1), w(2), w(3), w(4), w(5), w(6), w(7)];
        validate(op, &a, &sizes, data.len()).map_err(|m| bad(format!("pc {pc}: {m}")))?;
        code.push((op, a));
    }
    if code.last().map(|c| c.0) != Some(Op::Halt) {
        return Err(bad("program does not end with halt"));
    }

    Ok(Program {
        image_id: hex(&raw[body_end..]),
        input_buf,
        output_buf,
        sizes,
        code,
        data: data.to_vec(),
    })
}

fn validate(op: Op, a: &[u32; 7], sizes: &[usize], data_len: usize) -> Result<(), String> {
    let buf = |i: u32, need: usize| -> Result<(), String> {
        match sizes.get(i as usize) {
            Some(&s) if s >= need => Ok(()),
            Some(_) => Err(format!("buffer {i} too small (needs {need})")),
            None => Err(format!("buffer index {i} out of range")),
        }
    };
    match op {
        Op::Halt => Ok(()),
        Op::Dense | Op::DenseRelu => {
            let (rows, cols) = (a[4] as usize, a[5] as usize);
            buf(a[0], rows)?;
            buf(a[1], cols)?;
            if a[6] > 31 {
                return Err("shift out of range".into());
            }
            let w_end = (a[2] as usize).checked_add(rows.checked_mul(cols).ok_or("overflow")?);
            let b_end = (a[3] as usize).checked_add(rows.checked_mul(4).ok_or("overflow")?);
            if w_end.map_or(true, |e| e > data_len) || b_end.map_or(true, |e| e > data_len) {
                return Err("constant data out of bounds".into());
            }
            if a[3] % 4 != 0 {
                return Err("misaligned bias".into());
            }
            Ok(())
        }
        Op::Relu => {
            buf(a[0], a[2] as usize)?;
            buf(a[1], a[2] as usize)
        }
        Op::Argmax => {
            buf(a[0], 1)?;
            buf(a[1], a[2] as usize)
        }
        Op::Add => {
            buf(a[0], a[3] as usize)?;
            buf(a[1], a[3] as usize)?;
            buf(a[2], a[3] as usize)
        }
    }
}

struct Outcome {
    output: Vec<i32>,
    cycles: u64,
    executed: u64,
}

fn ceil_div(a: u64, b: u64) -> u64 {
    (a + b - 1) / b
}

fn run(p: &Program, input: &[i32]) -> Result<Outcome, Fault> {
    let want = p.sizes[p.input_buf];
    if input.len() != want {
        return Err(Fault::Run(format!("input has {} values, model expects {want}", input.len())));
    }
    if input.iter().any(|v| !(-128..=127).contains(v)) {
        return Err(Fault::Run("input value outside i8 range".into()));
    }
    let mut bufs: Vec<Vec<i32>> = p.sizes.iter().map(|&n| vec![0; n]).collect();
    bufs[p.input_buf].copy_from_slice(input);

    let (mut cycles, mut executed) = (0u64, 0u64);
    for (op, a) in &p.code {
        executed += 1;
        match op {
            Op::Halt => break,
            Op::Dense | Op::DenseRelu => {
                let (dst, src) = (a[0] as usize, a[1] as usize);
                let (w_off, b_off) = (a[2] as usize, a[3] as usize);
                let (rows, cols, shift) = (a[4] as usize, a[5] as usize, a[6]);
                for r in 0..rows {
                    let bias = i32::from_le_bytes(p.data[b_off + 4 * r..b_off + 4 * r + 4].try_into().unwrap());
                    let mut acc = bias as i64;
                    for c in 0..cols {
                        let w = p.data[w_off + r * cols + c] as i8 as i64;
                        acc += w * bufs[src][c] as i64;
                    }
                    let mut y = (acc >> shift).clamp(-128, 127) as i32;
                    if *op == Op::DenseRelu {
                        y = y.max(0);
                    }
                    bufs[dst][r] = y;
                }
                cycles += ceil_div((rows * cols) as u64, 16) + rows as u64;
            }
            Op::Relu => {
                let (dst, src, n) = (a[0] as usize, a[1] as usize, a[2] as usize);
                for i in 0..n {
                    bufs[dst][i] = bufs[src][i].max(0);
                }
                cycles += ceil_div(n as u64, 8);
            }
            Op::Add => {
                let (dst, x, y, n) = (a[0] as usize, a[1] as usize, a[2] as usize, a[3] as usize);
                for i in 0..n {
                    bufs[dst][i] = (bufs[x][i] + bufs[y][i]).clamp(-128, 127);
                }
                cycles += ceil_div(n as u64, 8);
            }
            Op::Argmax => {
                let (dst, src, n) = (a[0] as usize, a[1] as usize, a[2] as usize);
                let mut best = 0usize;
                for i in 1..n {
                    if bufs[src][i] > bufs[src][best] {
                        best = i;
                    }
                }
                bufs[dst][0] = best as i32;
                cycles += n as u64;
            }
        }
    }
    Ok(Outcome { output: bufs[p.output_buf].clone(), cycles, executed })
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn load(path: &str) -> Result<Program, Fault> {
    let raw = fs::read(path).map_err(|e| Fault::Image(format!("cannot read {path}: {e}")))?;
    parse(&raw)
}

fn dispatch(args: &[String]) -> Result<String, Fault> {
    let usage = || Fault::Usage("usage: tcsrt <run|verify|info> <image> [--input v1,v2,...] | --version".into());
    match args.get(1).map(String::as_str) {
        Some("--version") => Ok(format!("tcsrt {VERSION}")),
        Some("verify") => {
            let p = load(args.get(2).ok_or_else(usage)?)?;
            Ok(format!("ok image_id={}", p.image_id))
        }
        Some("info") => {
            let p = load(args.get(2).ok_or_else(usage)?)?;
            Ok(format!(
                "image_id={} instructions={} buffers={} input_len={} data_bytes={}",
                p.image_id,
                p.code.len(),
                p.sizes.len(),
                p.sizes[p.input_buf],
                p.data.len()
            ))
        }
        Some("run") => {
            let path = args.get(2).ok_or_else(usage)?;
            if args.get(3).map(String::as_str) != Some("--input") {
                return Err(usage());
            }
            let text = args.get(4).ok_or_else(usage)?;
            let mut input = Vec::new();
            for tok in text.split(',').map(str::trim).filter(|t| !t.is_empty()) {
                input.push(tok.parse::<i32>().map_err(|_| Fault::Run(format!("invalid input value '{tok}'")))?);
            }
            let p = load(path)?;
            let out = run(&p, &input)?;
            let vals: Vec<String> = out.output.iter().map(|v| v.to_string()).collect();
            Ok(format!(
                "{{\"image_id\":\"{}\",\"output\":[{}],\"cycles\":{},\"instructions\":{}}}",
                p.image_id,
                vals.join(","),
                out.cycles,
                out.executed
            ))
        }
        _ => Err(usage()),
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().collect();
    match dispatch(&args) {
        Ok(line) => {
            println!("{line}");
            ExitCode::SUCCESS
        }
        Err(fault) => {
            eprintln!("tcsrt: error: {}", fault.message());
            ExitCode::from(fault.code())
        }
    }
}
