import { renderToStaticMarkup } from "react-dom/server";
import { AUTHOR_NAME, DESCRIPTION, PUBLISHER_URL, SITE_NAME, SUPPORT_EMAIL, type SitePage } from "./content";
import { questions } from "./Faq";
import {
  downloadChoices,
  downloads,
  downloadUrl,
  includesWorkspace,
  osNames,
  publishedPlatforms,
  release,
} from "./release";
import { absolute, documentTitle, SOCIAL_IMAGE, socialImage, socialImageAlt, type SeoConfig } from "./seo";

/** Plain text of a rendered answer, for FAQ rich results. */
function plainText(node: React.ReactNode): string {
  return renderToStaticMarkup(<>{node}</>)
    .replace(/<\/(p|li|ol|ul)>/g, " ")
    .replace(/<[^>]+>/g, "")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#x27;", "'")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The schema.org graph for one page as a JSON-LD script tag: who makes the site, what the app is and costs, where the
 * page sits, and on the home page its questions. Download metadata comes from downloads.json.
 */
export function renderStructuredData(page: SitePage, config: SeoConfig): string {
  if (!config.origin || !page.index) {
    return "";
  }
  const home = absolute(config.origin, "/");
  const url = absolute(config.origin, page.path);
  const image = absolute(config.origin, "/og.png");
  const pageImage = absolute(config.origin, socialImage(page));
  const graph: object[] = [
    {
      "@type": "Organization",
      "@id": `${home}#organization`,
      name: AUTHOR_NAME,
      url: PUBLISHER_URL,
      logo: absolute(config.origin, "/icon-512.png"),
      email: SUPPORT_EMAIL,
    },
    {
      "@type": "WebSite",
      "@id": `${home}#website`,
      name: SITE_NAME,
      url: home,
      description: DESCRIPTION,
      inLanguage: "en",
      publisher: { "@id": `${home}#organization` },
    },
    {
      "@type": "SoftwareApplication",
      "@id": `${home}#software`,
      name: SITE_NAME,
      description: includesWorkspace(release.version) ? DESCRIPTION : "The app makes and edits images offline.",
      url: home,
      image,
      screenshot: absolute(
        config.origin,
        includesWorkspace(release.version) ? "/shots/workspace-handoff.png" : "/shots/app-library.png",
      ),
      applicationCategory: includesWorkspace(release.version) ? "ProductivityApplication" : "MultimediaApplication",
      applicationSubCategory: includesWorkspace(release.version) ? "Local personal AI agents" : "AI image generator",
      operatingSystem: [...new Set(publishedPlatforms.map((platform) => osNames[platform]))],
      memoryRequirements: "16 GB RAM minimum; 32 GB recommended",
      softwareVersion: release.version,
      datePublished: release.date,
      downloadUrl: publishedPlatforms.map((platform) =>
        absolute(config.origin, downloadUrl(platform, downloads[platform]!)),
      ),
      installUrl: absolute(config.origin, downloadChoices),
      releaseNotes: absolute(config.origin, "/changelog"),
      isAccessibleForFree: true,
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD", availability: "https://schema.org/InStock" },
      author: { "@id": `${home}#organization` },
      publisher: { "@id": `${home}#organization` },
    },
    {
      "@type": "WebPage",
      "@id": `${url}#webpage`,
      url,
      name: documentTitle(page),
      description: page.seoDescription ?? page.description,
      inLanguage: "en",
      isPartOf: { "@id": `${home}#website` },
      about: { "@id": `${home}#software` },
      primaryImageOfPage: { "@type": "ImageObject", url: pageImage, ...SOCIAL_IMAGE, caption: socialImageAlt(page) },
    },
    {
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: SITE_NAME, item: home },
        ...(page.path === "/" ? [] : [{ "@type": "ListItem", position: 2, name: page.crumb ?? page.title, item: url }]),
      ],
    },
  ];
  if (page.path === "/") {
    graph.push({
      "@type": "FAQPage",
      "@id": `${home}#faq`,
      mainEntity: questions.map((item) => ({
        "@type": "Question",
        name: item.q,
        acceptedAnswer: { "@type": "Answer", text: plainText(item.a) },
      })),
    });
  }
  const json = JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replaceAll("<", "\\u003c");
  return `<script type="application/ld+json">${json}</script>`;
}
