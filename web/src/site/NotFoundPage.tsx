import { Layout } from "../components/Layout";

export function NotFoundPage(): React.JSX.Element {
  return (
    <Layout>
      <section className="reading-page" data-reveal="lead">
        <h1 className="text-title">Page not found</h1>
        <p className="mt-4 text-lede text-ink-muted">That page does not exist, but the app does.</p>
        <a href="/" className="control mt-8">
          Go Home
        </a>
      </section>
    </Layout>
  );
}
