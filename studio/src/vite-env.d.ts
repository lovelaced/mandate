/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_MANDATE_HUB?: string;
  /** dotNS name the mini app is published under (default mandateapp.paseo) */
  readonly VITE_MANDATE_PRODUCT?: string;
  /** development builds only: the chain a test key talks to (default ws://localhost:8000) */
  readonly VITE_MANDATE_WS?: string;
}
