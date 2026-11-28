export interface BuildStats {
  totalBuilds: number;
  successfulBuilds: number;
  warnings: number;
  errors: number;
  avgDuration: number;
}

const STORAGE_KEY = "rmake_build_stats";

export const DEMO_PRESENTATION_STATS: BuildStats = {
  totalBuilds: 47,
  successfulBuilds: 44,
  warnings: 12,
  errors: 3,
  avgDuration: 2847,
};

export function loadBuildStats(): BuildStats {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw) as BuildStats;
  } catch {
    /* ignore */
  }
  return {
    totalBuilds: 0,
    successfulBuilds: 0,
    warnings: 0,
    errors: 0,
    avgDuration: 0,
  };
}

export function saveBuildStats(stats: BuildStats): void {
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(stats));
}

export function applyBuildResult(
  stats: BuildStats,
  result: { success: boolean; duration_ms: number; warnings: number; errors: number },
): BuildStats {
  const totalBuilds = stats.totalBuilds + 1;
  const successfulBuilds = stats.successfulBuilds + (result.success ? 1 : 0);
  const warnings = stats.warnings + result.warnings;
  const errors = stats.errors + result.errors;
  const avgDuration = Math.round(
    (stats.avgDuration * stats.totalBuilds + result.duration_ms) / totalBuilds,
  );
  return { totalBuilds, successfulBuilds, warnings, errors, avgDuration };
}