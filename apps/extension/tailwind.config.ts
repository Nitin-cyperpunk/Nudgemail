import type { Config } from "tailwindcss";
export default { content: ["./index.html", "./src/**/*.{ts,tsx}"], theme: { extend: { colors: { ink: "#20221f", paper: "#f6f5f1", violet: "#6558d3" } } }, plugins: [] } satisfies Config;
