// Single source of truth for the version shown in the UI: package.json, which release.yml
// requires to match tauri.conf.json and both Cargo.toml files. Vite keeps only this one field.
import { version } from "../../package.json";

export const APP_VERSION: string = version;

/** "v0.1.1-rc1" */
export const APP_VERSION_LABEL = `v${APP_VERSION}`;
