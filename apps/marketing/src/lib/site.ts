export const GITHUB_REPOSITORY_URL = "https://github.com/KimDaeHyun00/stego";
export const GITHUB_RELEASES_URL = `${GITHUB_REPOSITORY_URL}/releases`;
export const GITHUB_LICENSE_URL = `${GITHUB_REPOSITORY_URL}/blob/main/LICENSE`;
export const GITHUB_NOTICE_URL = `${GITHUB_REPOSITORY_URL}/blob/main/NOTICE.md`;
export const GITHUB_TRADEMARK_URL = `${GITHUB_REPOSITORY_URL}/blob/main/TRADEMARK.md`;
export const GITHUB_ARCHITECTURE_URL = `${GITHUB_REPOSITORY_URL}/blob/main/docs/ARCHITECTURE.md`;
export const GITHUB_BRAND_URL = `${GITHUB_REPOSITORY_URL}/blob/main/docs/BRAND.md`;
export const GITHUB_GUIDE_URL = `${GITHUB_REPOSITORY_URL}/blob/main/docs/user/README.md`;
export const GITHUB_CLI_GUIDE_URL = `${GITHUB_REPOSITORY_URL}/blob/main/docs/user/cli.md`;
export const GITHUB_BENCHMARK_URL = `${GITHUB_REPOSITORY_URL}/blob/main/crates/transcript-scan/RESULTS.md`;
export const GITHUB_SCAN_BENCHMARK_URL = GITHUB_BENCHMARK_URL;
export const GITHUB_INGESTION_BENCHMARK_URL = `${GITHUB_REPOSITORY_URL}/blob/main/crates/provcore/RESULTS.md`;

const INSTALL_SCRIPTS_URL = "https://raw.githubusercontent.com/KimDaeHyun00/stego/main/scripts";
export const CLI_INSTALL_COMMANDS = {
  linux: `curl -fsSL ${INSTALL_SCRIPTS_URL}/install.sh | sh`,
  windows: `irm ${INSTALL_SCRIPTS_URL}/install.ps1 | iex`,
};
