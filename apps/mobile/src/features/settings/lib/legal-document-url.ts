// The fork publishes no marketing-site legal pages; the repository documents are the legal pages.
const REPOSITORY_URL = "https://github.com/KimDaeHyun00/stego";

export const LEGAL_URL = REPOSITORY_URL;
const PRIVACY_POLICY_URL = `${REPOSITORY_URL}/blob/main/SECURITY.md`;
const SECURITY_POLICY_URL = `${REPOSITORY_URL}/blob/main/SECURITY.md`;
const TERMS_OF_SERVICE_URL = `${REPOSITORY_URL}/blob/main/LICENSE`;

const ALLOWED_LEGAL_DOCUMENT_URLS = [
  LEGAL_URL,
  PRIVACY_POLICY_URL,
  TERMS_OF_SERVICE_URL,
  SECURITY_POLICY_URL,
] as const;

function webDocumentIdentity(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;

    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    return `${url.origin}${pathname}`;
  } catch {
    return null;
  }
}

const ALLOWED_LEGAL_DOCUMENT_IDENTITIES = new Set(
  ALLOWED_LEGAL_DOCUMENT_URLS.map(webDocumentIdentity).filter(
    (value): value is string => value !== null,
  ),
);

export function isLegalDocumentUrl(value: string): boolean {
  const identity = webDocumentIdentity(value);
  return identity !== null && ALLOWED_LEGAL_DOCUMENT_IDENTITIES.has(identity);
}
