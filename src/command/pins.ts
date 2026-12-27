// What tabctl downloads, and what it must be. setup, the tests and GitHub all read this file.
export const NODE = {
  version: '26.15.1',
  sha256: {
    'darwin-arm64.tar.xz': '6c0bb15defe2f5ce840456c1fbb47a9e53a5783ae6a6da0014b73bb81f0d2d20',
    'darwin-x64.tar.xz': 'ebe87985d5839d0a8e44eadaab59b7beb8c06e5f76edd492c3f00c4859311fc9',
    'linux-arm64.tar.xz': '47740c479c839dec174bfffccda8207540211c4d33031759fa168472f2fa6420',
    'linux-x64.tar.xz': '382e7f8a496c242fcfa2063d23d7904cb5b0629a6cb059e26548f047511e41ae',
    'win-arm64.zip': '41319cc1ed09ff2ec785fcc23343867d03e9479c5ebed3546a7fa50fb220729a',
    'win-x64.zip': 'd2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e',
  },
} as const;

/** 1Password's command-line tool. The signature of each was checked with 1Password's key before its hash was written here. */
export const OP = {
  version: '2.44.0',
  sha256: {
    darwin_amd64: 'a73a0a149320d5f8c46476518bcdd1e254e2aaf8328554988bb62ff359c19dea',
    darwin_arm64: 'b15f25d35c8738532ea9e3cc3fbdc53d69540e4bd7b54d2074fd561451a25f59',
    linux_amd64: '1a4ee124f17d306bb280916be7cb51b0ff897944f776f2110d2d19b05b54824c',
    linux_arm64: '8f16080e2a947bdc41b50c1169eb02c1b8a2aacda5a326ffbc67cc3833182c4a',
    windows_amd64: 'cde9dc31e5f0807b1190b852f6c3a82856d2fdbc439637440dc4883c8a598aa3',
  },
} as const;
