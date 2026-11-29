export const defaultSiteName = "Hawk's Eye"

export function siteName(): string {
   return process.env.PORTFOLIO_SITE_NAME?.trim() || defaultSiteName
}

export function pageTitle(title: string): string {
   return `${title} | ${siteName()}`
}
