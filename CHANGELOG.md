# Changelog

All notable changes to this project are documented here, generated automatically from the [Conventional Commits](https://www.conventionalcommits.org/) by [semantic-release](https://github.com/semantic-release/semantic-release).

## [1.7.8](https://github.com/maxgfr/leboncoin-cdp/compare/v1.7.7...v1.7.8) (2026-12-24)


### Bug Fixes

* keep the comments of annonce.md when its state is written back ([15c63fc](https://github.com/maxgfr/leboncoin-cdp/commit/15c63fcb65b5db4720f0b7f7facefed89119994a))
* **scrape:** make --retries read a failed page again ([965eac1](https://github.com/maxgfr/leboncoin-cdp/commit/965eac10642d136ebb61007c10b99e9b1b644cdf))

## [1.7.7](https://github.com/maxgfr/leboncoin-cdp/compare/v1.7.6...v1.7.7) (2026-12-24)


### Bug Fixes

* do not confirm a dialog about an ad whose title starts with ours ([9711c16](https://github.com/maxgfr/leboncoin-cdp/commit/9711c16739cccf174d7ac2216c490c5f29904180))
* do not read another exemption as « Non soumis au DPE » ([743eb00](https://github.com/maxgfr/leboncoin-cdp/commit/743eb006adb40bea2361485482ec894d67583c0a))
* do not record an ad whose title only contains ours ([c11e8a2](https://github.com/maxgfr/leboncoin-cdp/commit/c11e8a23ec4c3668612306d08a22c3590dfe33cb))
* keep the edits made to annonce.md while a command waits ([c27e36b](https://github.com/maxgfr/leboncoin-cdp/commit/c27e36bbd6c643646b2afea7c176d66c6a0967af))
* **record:** refuse another ad when annonce.md only has a URL ([3c4b31e](https://github.com/maxgfr/leboncoin-cdp/commit/3c4b31ef976eae4fa4db20b43a0fed9d74210ec9))
* refuse a known key written in another case ([4de7099](https://github.com/maxgfr/leboncoin-cdp/commit/4de7099662cc76fe16e09afcffdd5dadbd72b66a))
* **scrape:** apply --rate-limit 0 ([d9e046e](https://github.com/maxgfr/leboncoin-cdp/commit/d9e046e88fa18139c19303b44188eb5beb40cf7b))
* **scrape:** do not take another ad's details for the one asked for ([723f2c9](https://github.com/maxgfr/leboncoin-cdp/commit/723f2c9fdeaa1246bbf716dc07f2938b38727e2a))
* **scrape:** report ads without a URL and replace old details ([924c200](https://github.com/maxgfr/leboncoin-cdp/commit/924c200a406d4ce8e1eb96b8afdaec09c1a07220))

## [1.7.6](https://github.com/maxgfr/leboncoin-cdp/compare/v1.7.5...v1.7.6) (2026-12-22)


### Bug Fixes

* **cdp:** drop the timers of pending commands once the tab is closed ([5093e42](https://github.com/maxgfr/leboncoin-cdp/commit/5093e424cb3106b504d77d943263fbec46c10ed0))
* **comparables:** take the mean of the two middle prices as the median ([670c6bb](https://github.com/maxgfr/leboncoin-cdp/commit/670c6bbfba164c378cc18a6c787d4f56bddc409a))
* refuse what cannot be done safely on the owner's account ([ef7fd48](https://github.com/maxgfr/leboncoin-cdp/commit/ef7fd48a285fc77706c612a3bc877759e3365c88))
* **scrape:** report a partial scrape instead of a success ([1211655](https://github.com/maxgfr/leboncoin-cdp/commit/1211655aee35843ca7d6a1f0d2cab783cef4134b))

## [1.7.5](https://github.com/maxgfr/leboncoin-cdp/compare/v1.7.4...v1.7.5) (2026-12-22)


### Bug Fixes

* **skill:** ship the skill in its own folder ([#297](https://github.com/maxgfr/leboncoin-cdp/issues/297)) ([a09e03f](https://github.com/maxgfr/leboncoin-cdp/commit/a09e03f431f78bd1d14a0fa00e48acba449d5628))

## [1.7.4](https://github.com/maxgfr/leboncoin-cdp/compare/v1.7.3...v1.7.4) (2026-12-22)


### Bug Fixes

* **browser:** no keychain dialog for a profile created under another HOME ([1e3b390](https://github.com/maxgfr/leboncoin-cdp/commit/1e3b3904bde63fce9bc51d1ce53326c1685aeb75))
* **cdp:** stop waiting once the browser tab is closed ([0635b8f](https://github.com/maxgfr/leboncoin-cdp/commit/0635b8f580a44abbb272866546a8d788cac19725))
* take an input that ends without an answer as a no ([a6d798a](https://github.com/maxgfr/leboncoin-cdp/commit/a6d798ab1eef4b5130eeeb917901a8bd5bc93a5a))

## [1.7.3](https://github.com/maxgfr/leboncoin-cdp/compare/v1.7.2...v1.7.3) (2026-12-21)


### Bug Fixes

* **publish:** handle real-estate deposits and reject unfinished descriptions ([ccf251b](https://github.com/maxgfr/leboncoin-cdp/commit/ccf251b061b414227aa25314c5da8296df9d14e2))

## [1.7.2](https://github.com/maxgfr/leboncoin-cdp/compare/v1.7.1...v1.7.2) (2026-12-02)


### Bug Fixes

* **security:** owner-only scraper home, loopback CDP, explicit consent and untrusted-data rules ([#296](https://github.com/maxgfr/leboncoin-cdp/issues/296)) ([5b57351](https://github.com/maxgfr/leboncoin-cdp/commit/5b573519a4fd1993e96011b97f906890f895139c))

## [1.7.1](https://github.com/maxgfr/leboncoin-cdp/compare/v1.7.0...v1.7.1) (2026-11-25)


### Bug Fixes

* **deposit:** drive today's 3-step wizard end to end over CDP ([2506d80](https://github.com/maxgfr/leboncoin-cdp/commit/2506d80b39d26a45b69d1e1e3d0ca4690daefa58))

# [1.7.0](https://github.com/maxgfr/leboncoin-cdp/compare/v1.6.0...v1.7.0) (2026-11-25)


### Features

* **computer-use:** match the live deposit wizard and run comparables in the user's browser ([12f80d2](https://github.com/maxgfr/leboncoin-cdp/commit/12f80d2e72596c8615defd0e030c680633ef9b8b))

# [1.6.0](https://github.com/maxgfr/leboncoin-cdp/compare/v1.5.0...v1.6.0) (2026-11-25)


### Features

* **computer-use:** run every account action by computer use in the user's own browser ([19ac29b](https://github.com/maxgfr/leboncoin-cdp/commit/19ac29bd3661432a3e4cd6186589a0773de83624))

# [1.5.0](https://github.com/maxgfr/leboncoin-cdp/compare/v1.4.0...v1.5.0) (2026-11-25)


### Features

* **computer-use:** recommend dev-browser attached to the scraper window ([61f9fbe](https://github.com/maxgfr/leboncoin-cdp/commit/61f9fbe4563e41cfc65b7ae8b892f8299060cff6))
* isolated scraper profile by default and a computer-use mode ([8e25485](https://github.com/maxgfr/leboncoin-cdp/commit/8e25485941dcd655205246d07c31d3b9403b23dd))

# [1.4.0](https://github.com/maxgfr/leboncoin-cdp/compare/v1.3.0...v1.4.0) (2026-10-08)


### Features

* **skill:** let the agent invoke leboncoin on request ([0d62f45](https://github.com/maxgfr/leboncoin-cdp/commit/0d62f45e5fc06395c604287a5b11511cdb4bb974))

# [1.3.0](https://github.com/maxgfr/leboncoin-cdp/compare/v1.2.3...v1.3.0) (2026-10-01)


### Bug Fixes

* **deposit:** fixes found by walking the live wizard (nothing submitted) ([87310f8](https://github.com/maxgfr/leboncoin-cdp/commit/87310f8dde10b328c8b73baa639364d71e60f9fe))
* **scrape:** search bare keywords as text and find ad payloads by shape ([d8d9dac](https://github.com/maxgfr/leboncoin-cdp/commit/d8d9dac1076087299b4f2c67069990476ad1f789))


### Features

* **browser:** remember the browser and keep one lean profile per browser ([f2f8ac0](https://github.com/maxgfr/leboncoin-cdp/commit/f2f8ac0f50ca354b95bd1dc3ae0bf01d2f4cd70f))
* **deposit:** drive the multi-step deposit wizard by field meaning ([8cbcfca](https://github.com/maxgfr/leboncoin-cdp/commit/8cbcfca9da673ec72af553305c44e1f27c761b49))
* doctor command, site.json overrides and a structural final-step guard ([28f40a5](https://github.com/maxgfr/leboncoin-cdp/commit/28f40a5e88ff497dd76d855c19ed319aa96349a0))
* **scrape:** survive a front-end migration and make --save-raw work ([2be2763](https://github.com/maxgfr/leboncoin-cdp/commit/2be2763bcae46270b0a805a1ec22c828a315c9f6))

## [1.2.3](https://github.com/maxgfr/leboncoin-cdp/compare/v1.2.2...v1.2.3) (2026-09-09)


### Bug Fixes

* **skills:** preserve manual invocation across agent hosts ([e26d69e](https://github.com/maxgfr/leboncoin-cdp/commit/e26d69e59a94d59667396eab85193f7a01c263f5))

## [1.2.2](https://github.com/maxgfr/leboncoin-cdp/compare/v1.2.1...v1.2.2) (2026-08-25)


### Bug Fixes

* make leboncoin compatible with Codex ([18bcbae](https://github.com/maxgfr/leboncoin-cdp/commit/18bcbaeb03bb11b4af107d3e9126452b0bb794e4))

## [1.2.1](https://github.com/maxgfr/leboncoin-cdp/compare/v1.2.0...v1.2.1) (2026-06-16)


### Bug Fixes

* working CDP bundle (createRequire) + robust login probe (hostname guard) ([3ba544e](https://github.com/maxgfr/leboncoin-cdp/commit/3ba544e04974f1dd700630cbc963512691d7953c))

# [1.2.0](https://github.com/maxgfr/leboncoin-cdp/compare/v1.1.0...v1.2.0) (2026-06-16)


### Features

* login verification, push-readiness, dynamic form introspection, and listing lifecycle ([7e25305](https://github.com/maxgfr/leboncoin-cdp/commit/7e253059d5c8d3ac7bb2bf072dc2b0aca70ede38))

# [1.1.0](https://github.com/maxgfr/leboncoin-cdp/compare/v1.0.0...v1.1.0) (2026-06-15)


### Features

* publish diagnostics — screenshot + field report, ask-when-missing, intake flags ([c9cc952](https://github.com/maxgfr/leboncoin-cdp/commit/c9cc9528f3ef16348ae4925559e9b479e3eb9a2e))

# 1.0.0 (2026-06-15)


* feat!: manage Leboncoin listings as markdown and publish/delete via CDP ([0bd84cc](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/0bd84ccd5fddcef9cfabe18dba86257d4fd7bc49))


### Bug Fixes

* all json ([6b4777e](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/6b4777ea89e463239e9644ddfa85f09700ad3500))
* build esm ([99452d1](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/99452d19b13e9c5effd8e1ac4e865bda8cd58cb4))
* dev ([cf4f289](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/cf4f289feb386beedcdcfae65652121c5e95988b))
* exploit ([f652a47](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/f652a47cd440db1e4ee60729bee0b6e759c3bbfa))
* force UTC parsing for dates to fix CI timezone issues ([81fff6b](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/81fff6b37debb9d5f27c73f25b40921a60badf12))
* headless ([ed84e91](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/ed84e9127f39c0e362a45fdc6c23e70b939c66d5))
* headless ([e1e8380](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/e1e8380c1dbd2c3933f497dbbd621d7190b2e881))
* lbc ([4ff0312](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/4ff0312733b1dccb0a2557d16ab40f0680033fec))
* lbc ([f220f00](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/f220f0097f8007df25668063a3557dae7a154843))
* main ([a7f7ee3](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/a7f7ee3a8697817933c9383b3e08ad942e930f9b))
* multi fetch ([7c67899](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/7c67899c9d74938cb5783ebce78c5bdde480acf4))
* new version ([12394b3](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/12394b35f4b45eed1cbbfea228697e528d6d8806))
* new version ([8826a7a](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/8826a7ac1d59be148a512c77a001f95ca09dfd75))
* node version ([ac983ae](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/ac983ae89244e561c0febd0f6ee92cb8ad536e8f))
* scrapping ([71b0145](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/71b0145278e34fa1cab74e7093f5950fc4d69fcb))
* screenshot ([37ca83b](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/37ca83bfc9f53e7cab925de3cfdc13cef9634777))
* struct ([677da9d](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/677da9d5ff0b4d90b1ad42cb48f14f98d66ecee0))
* support map (/carte) URLs, add --max-pages, speed up navigation ([d330ed5](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/d330ed58c789c1b977075c5d126b3be250503833))
* test ([a23464d](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/a23464dabe147d3fb7f1a0ef8bec1753b84c5478))
* test ([b1d0112](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/b1d0112ecbf8b338347bb4579d4580eabfa3a202))
* test ([d74c375](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/d74c3759f556fddea9e22bd90d67542196123f70))
* test ([fd53826](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/fd53826080db95ff048e6569626ba9ff04c20ce3))
* test ([29c7095](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/29c7095dc7791618bb2aee1e1ca58f5a862895e3))
* test ([d693903](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/d693903319bf03eb18ba0fb8ead41a38414b25bb))
* test ([7318b1c](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/7318b1c0745734db6342556beb5fdb59bdc851a0))
* test ([42fe50f](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/42fe50fd0cc468ba4ed444f26141e05c1898ae04))
* timezone-independent tests and safe profile copying ([15d9847](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/15d984792aee46af5cf97f71b857ddd106f39427))
* ui ([17fe6eb](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/17fe6eb7546ae20857979e9382d3402d9834eeea))
* update GitHub workflows to use pnpm and Node.js 20 ([fb92219](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/fb92219cdbeb9d807f650158e5eb141c7bceb10e))
* update project name and repository links in package.json and README.md ([f90251d](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/f90251df38555a41681d95df0a98826e1848fe7d))


### Features

* enhance cross-platform browser support and auto-detection ([cec4ea3](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/cec4ea35939bbbd1c276c9ae0f3cbbfdab3b7c54))
* implement persistent scraper profile and reset functionality ([ae03da6](https://github.com/maxgfr/leboncoin-cdp-scraper/commit/ae03da655dcfad2797bab04eb0ed14501a9c1013))


### BREAKING CHANGES

* the CLI entrypoint is `node scripts/leboncoin.mjs <command>`; the
old `pnpm start -- --query …` invocation is now `leboncoin scrape --query …`.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
