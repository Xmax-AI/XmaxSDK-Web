import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => {
  if (!["china", "overseas", "development", "production", "test"].includes(mode)) {
    throw new Error(`Unknown XLab mode "${mode}". Use --mode china or --mode overseas.`);
  }

  return {
    plugins: [react()],
    resolve: {
      alias: {
        // 开发时直接使用包源码，无需先构建 SDK。
        "@xmaxai/web-sdk/react": fileURLToPath(
          new URL("../../packages/xmax-sdk/src/react/index.ts", import.meta.url),
        ),
        "@xmaxai/web-sdk": fileURLToPath(
          new URL("../../packages/xmax-sdk/src/index.ts", import.meta.url),
        ),
      },
    },
    server: {
      port: 7100,
      strictPort: false,
    },
  };
});
