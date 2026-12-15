export const SITE_NAME = "Abliterato";
export const SOURCE_REPOSITORY = "https://github.com/pwhq/abliterato";
export const TAGLINE = "Uncensored AI on Your Computer";
export const DESCRIPTION = "Abliterato is a local, unrestricted, and free all-in-one AI app like Claude or ChatGPT.";

export interface SitePage {
  readonly path: string;
  /** Shown in the browser tab after the site name. */
  readonly title: string;
  readonly description: string;
  /** Full <title> for search results, when the on-page title is too short to say what the page is. */
  readonly seoTitle?: string;
  /** Meta description for search results, when it should say more than the on-page line. */
  readonly seoDescription?: string;
  /** Short name in breadcrumbs. */
  readonly crumb?: string;
  /** Listed in the sitemap and indexable on production. */
  readonly index: boolean;
  /** The page's social card: a headline of at most three lines and short facts for the strip beneath it. */
  readonly card: { readonly headline: string; readonly facts: readonly string[] };
}

export const pages: readonly SitePage[] = [
  {
    path: "/",
    title: TAGLINE,
    description: DESCRIPTION,
    seoTitle: `${SITE_NAME}: ${TAGLINE}`,
    seoDescription:
      "Meet your local AI agents. Ask questions, work with your files and apps, and schedule recurring tasks on your own computer.",
    index: true,
    card: { headline: TAGLINE, facts: ["Free", "Offline after setup", "Windows, macOS and Linux"] },
  },
  {
    path: "/agents",
    title: "For agents",
    description:
      "Connect your AI agent to Abliterato so you can ask for a picture or a photo edit in the chat you already use.",
    seoTitle: `Use ${SITE_NAME} with your AI agent`,
    index: true,
    card: { headline: "Use Abliterato with your AI agent", facts: ["MCP and REST", "Claude Code", "Codex", "Cursor"] },
  },
  {
    path: "/privacy",
    title: "Privacy",
    description: "Find out what Abliterato saves on your computer and when it needs an internet connection.",
    seoTitle: `Privacy: what ${SITE_NAME} saves`,
    index: true,
    card: { headline: "Privacy policy", facts: ["Models run on your computer", "No ads or analytics scripts"] },
  },
  {
    path: "/changelog",
    title: "Changelog",
    description: "See what changed in each released version of the Abliterato desktop app.",
    seoTitle: `${SITE_NAME} changelog and release notes`,
    index: true,
    card: { headline: "Changelog", facts: ["Desktop app releases", "One section per version"] },
  },
  {
    path: "/terms",
    title: "Terms of service",
    description: "Read the terms for your Abliterato download account, the desktop application and its model licenses.",
    seoTitle: `Terms of service for ${SITE_NAME}`,
    index: true,
    card: { headline: "Terms of service", facts: ["Download account", "Desktop app", "Model licenses"] },
  },
  {
    path: "/sign-in",
    title: "Sign in",
    description: "Sign in or create your Abliterato account to download the desktop app for your computer.",
    index: false,
    card: { headline: "Sign in to download", facts: ["Email link", "Google", "Discord"] },
  },
  {
    path: "/register",
    title: "Create an account",
    description: "Register for an Abliterato account to get your download link and install the app on your computer.",
    index: false,
    card: { headline: "Create an account", facts: ["Email link", "Google", "Discord"] },
  },
];

export const notFoundPage: SitePage = {
  path: "/404",
  title: "Page not found",
  description: "That page does not exist.",
  index: false,
  card: { headline: "Page not found", facts: [] },
};

export const AUTHOR_NAME = "Paraworks LLC";
export const PUBLISHER_URL = "https://paraworks.co";
export const SUPPORT_EMAIL = "support@paraworks.co";
export const MCP_URL = "http://127.0.0.1:4848/mcp";
export const CLAUDE_MCP_COMMAND = `claude mcp add --transport http abliterato ${MCP_URL}`;
export const INSTALL_COMMAND = "curl -fsSL https://abliterato.com/install.sh | bash";
export const APP_INSTALL_PROMPT = `Help me install Abliterato. Check my operating system and processor, then find the matching build at https://abliterato.com/#downloads. If it isn’t listed, tell me. Verify the archive against downloads.json and show me how to open the app and start Setup.`;
export const INSTALL_PROMPT = `Connect to my running Abliterato server. Add ${MCP_URL} as an MCP server named abliterato using Streamable HTTP. Check the connection with engine_status. If the server isn't running, tell me before trying to make an image.`;
