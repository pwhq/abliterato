// The desktop uses its private profile and image protocol. The web demo supplies memory-only equivalents.
export const preferences = window.abimg.preferences ?? window.localStorage;
export const imageURL = window.abimg.imageURL ?? ((path, width = 0) =>
  `img://f/?p=${encodeURIComponent(path)}${width ? `&w=${width}` : ''}`);
