import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { App, type PageData } from "./App";
import "./styles.css";

const element = document.getElementById("root");
if (!element) {
  throw new Error("The page is missing its #root element.");
}

// Pre-rendered pages carry their build-time data (the rendered agents guide) in a JSON block.
const dataElement = document.getElementById("page-data");
const data: PageData | undefined = dataElement?.textContent
  ? (JSON.parse(dataElement.textContent) as PageData)
  : undefined;

const app = (
  <StrictMode>
    <App path={element.dataset.pagePath ?? window.location.pathname} data={data} />
  </StrictMode>
);

// Production HTML is pre-rendered; development keeps Bun's React hot reload.
if (import.meta.hot) {
  const root = (import.meta.hot.data.root ??= createRoot(element));
  root.render(app);
} else if (element.hasChildNodes()) {
  hydrateRoot(element, app);
} else {
  createRoot(element).render(app);
}
