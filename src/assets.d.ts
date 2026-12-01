/// <reference types="vite/client" />

declare module "*.wav?inline" {
  const dataUrl: string;
  export default dataUrl;
}
