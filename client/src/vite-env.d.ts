/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * Origin of the Node/Socket.IO server, baked in at build time.
   * Split hosting (Cloudflare Pages): set to e.g. https://eternal-oath.onrender.com
   * Same-origin hosting / local dev: leave unset.
   */
  readonly VITE_SERVER_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
