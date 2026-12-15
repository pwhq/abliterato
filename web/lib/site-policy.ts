/** The pre-rendered shell uses one inline stylesheet for self-hosted fonts. */
export const inlineFontStyle = "'sha256-ez207OG5J1xT7hQKlBQaSoElXi6XWjvcbgMttjwjWyU='";
export const pagePolicy = `default-src 'self'; script-src 'self'; style-src 'self' ${inlineFontStyle}; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`;
export const demoPolicy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src data:; connect-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";
