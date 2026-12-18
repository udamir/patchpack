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
      { text: "Wire format", link: "/spec" },
      { text: "Demos", items: [{ text: "Game stream", link: "/game-stream" }, { text: "YAML playground", link: "/playground" }] },
    ],
    sidebar: [
      { text: "PatchPack", items: [
        { text: "Getting started", link: "/guide" },
        { text: "API reference", link: "/api" },
        { text: "Wire format", link: "/spec" },
        { text: "Game stream demo", link: "/game-stream" },
        { text: "YAML playground", link: "/playground" },
      ] },
    ],
    search: { provider: "local" },
    socialLinks: [{ icon: "github", link: "https://github.com/udamir/patchpack" }],
  },
})
