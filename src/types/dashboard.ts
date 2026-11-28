export interface DashboardCompilerInfo {
  name: string;
  version: string;
  path: string;
  hash: string;
  status: "verified" | "unverified" | "missing";
}