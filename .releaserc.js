// The config lives beside its toolchain in tools/release, which has its own
// lockfile so the npm that semantic-release bundles stays out of the root tree
// and its audit. Re-exported here because semantic-release looks for it in cwd.
export { default } from './tools/release/release.config.js'
