import { appInvoke, isTauriRuntime } from "./tauriBridge";

function downloadJsonInBrowser(filename: string, json: string): void {
  const blob = new Blob([json], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
    anchor.remove();
  }, 250);
}

/**
 * Saves JSON either via the Tauri save dialog (desktop) or a browser download.
 * @returns true if the user completed the save, false if they cancelled the dialog.
 */
export async function saveJsonReport(
  filename: string,
  data: unknown,
  options?: { dialogTitle?: string },
): Promise<boolean> {
  const json = JSON.stringify(data, null, 2);

  if (isTauriRuntime()) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const path = await save({
      title: options?.dialogTitle ?? "Save report",
      defaultPath: filename,
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (!path) {
      return false;
    }
    await appInvoke<void>("write_text_file", { path, contents: json });
    return true;
  }

  downloadJsonInBrowser(filename, json);
  return true;
}