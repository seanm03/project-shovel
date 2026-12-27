/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_CORE_MODE?: string;
  readonly VITE_BASE_PATH?: string;
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_CORE_WORKER?: string;
  readonly VITE_WORKER_THRESHOLD_BYTES?: string;
  readonly VITE_METADATA_ENABLED?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
