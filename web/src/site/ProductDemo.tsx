import { MascotWallpaper } from "../components/MascotWallpaper";

export function ProductDemo(): React.JSX.Element {
  return (
    <section id="demo" className="product-demo mascot-backdrop ruled-band" aria-labelledby="demo-title">
      <MascotWallpaper scale={0.4} />
      <figure data-reveal="">
        <figcaption>
          <h2 id="demo-title" className="text-title">
            Try it yourself
          </h2>
          <p className="mt-2 max-w-prose text-ink-muted">
            Try two chats on a sample computer: revise a checklist in Friday handoff, or recolor a teapot in Teapot
            studies. Reload to start over.
          </p>
        </figcaption>
        <div className="demo-screen">
          <iframe
            src="/demo/workspace.html"
            title="Abliterato interactive workspace"
            loading="lazy"
            sandbox="allow-scripts allow-forms"
            referrerPolicy="no-referrer"
          />
        </div>
      </figure>
    </section>
  );
}
