// Visual use cases of the bootstrap stage (TESTING.md): the one placeholder page, light and dark.
export const WIDTHS = [1400, 1024, 390];

export const CASES = [
  {
    id: "B1-placeholder", path: "/", dark: true,
    steps: async (p) => {
      const ok = await p.waitFor("document.querySelector('h1')?.textContent === 'datefinder' && /coming very soon/.test(document.body.textContent)", 5000);
      if (!ok) throw new Error("the placeholder page is not shown");
    },
  },
];
