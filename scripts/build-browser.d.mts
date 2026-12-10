import type { BuildOptions } from "esbuild"

/** esbuild options of the browser bundle (IIFE, global `patchpack`) */
export declare const options: (minify: boolean) => BuildOptions
export declare const buildBrowser: () => void
