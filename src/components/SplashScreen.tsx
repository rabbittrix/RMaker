import { motion } from "framer-motion";
import logoUrl from "../assets/rmake-logo.svg";

interface SplashScreenProps {
  onDismiss: () => void;
}

export function SplashScreen({ onDismiss }: SplashScreenProps) {
  return (
    <motion.div
      role="dialog"
      aria-label="RMake loading"
      className="fixed inset-0 z-[100] flex cursor-pointer items-center justify-center bg-[#07070c]"
      initial={{ opacity: 1 }}
      animate={{ opacity: 1 }}
      onClick={onDismiss}
      onKeyDown={(e) => {
        if (e.key === "Escape" || e.key === "Enter" || e.key === " ") {
          onDismiss();
        }
      }}
    >
      <motion.div
        className="pointer-events-none flex flex-col items-center gap-6 px-8"
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.45, ease: "easeOut" }}
      >
        <motion.div
          className="splash-glow-pulse rounded-3xl p-6"
          animate={{
            boxShadow: [
              "0 0 24px rgba(0, 243, 255, 0.35), 0 0 48px rgba(188, 19, 254, 0.25)",
              "0 0 40px rgba(0, 243, 255, 0.65), 0 0 72px rgba(188, 19, 254, 0.45)",
              "0 0 24px rgba(0, 243, 255, 0.35), 0 0 48px rgba(188, 19, 254, 0.25)",
            ],
          }}
          transition={{ duration: 2.2, repeat: Infinity, ease: "easeInOut" }}
        >
          <img
            src={logoUrl}
            alt="RMake"
            className="h-24 w-auto max-w-[min(90vw,520px)] object-contain"
            width={520}
            height={130}
          />
        </motion.div>
        <p className="text-sm font-medium tracking-[0.35em] text-slate-500 uppercase">
          Toolchain validation
        </p>
        <p className="text-xs text-slate-600">Click to continue</p>
      </motion.div>
    </motion.div>
  );
}