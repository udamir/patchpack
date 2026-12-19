import { defineConfig } from "vitepress"

export default defineConfig({
  title: "PatchPack",
  description: "Binary snapshots and JSON Patch streams",
  base: "/patchpack/",
  cleanUrls: true,
  themeConfig: {
    nav: [
      { text: "Guide", link: "/guide" },
      { text: "API", link: "/api" },
      { text: "Clients", link: "/clients" },
      { text: "Benchmarks", link: "/benchmarks" },
      { text: "Demos", items: [{ text: "Game stream", link: "/game-stream" }, { text: "YAML playground", link: "/playground" }] },
    ],
    sidebar: [
      { text: "PatchPack", items: [
        { text: "Getting started", link: "/guide" },
        { text: "API reference", link: "/api" },
        { text: "Direct object locations", link: "/api#direct-object-locations" },
        { text: "Prepared byte pairs", link: "/api#prepared-byte-pairs" },
        { text: "Wire format", link: "/spec" },
      ] },
      { text: "Clients", items: [
        { text: "Languages and platforms", link: "/clients" },
        { text: "C# SDK and Unity demo", link: "/dotnet" },
        { text: "Client SDK roadmap", link: "/client-roadmap" },
      ] },
      { text: "Performance and demos", items: [
        { text: "Benchmarks", link: "/benchmarks" },
        { text: "Game stream demo", link: "/game-stream" },
        { text: "YAML playground", link: "/playground" },
      ] },
    ],
    search: { provider: "local" },
    socialLinks: [{ icon: "github", link: "https://github.com/udamir/patchpack" }],
  },
})
