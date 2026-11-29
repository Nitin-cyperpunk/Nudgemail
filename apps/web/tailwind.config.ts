import type { Config } from "tailwindcss";
const config: Config = { content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"], theme: { extend: { colors: { paper: "#f6f5f1", ink: "#20221f", violet: "#6558d3" } } }, plugins: [] };
export default config;
