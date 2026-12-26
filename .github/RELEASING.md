# Releasing ytptube-mcp

Release Please owns stable version selection, release tags, and GitHub
Releases. Publishing a GitHub Release starts a separate workflow that builds
the npm package and publishes it. Release notes live on the GitHub Release; this
project does not maintain a `CHANGELOG.md`.

## Repository setup

Configure a fine-grained personal access token as the `RELEASE_PLEASE_TOKEN`
Actions secret. Limit the token to this repository and grant it these
repository permissions:

- Contents: read and write
- Issues: read and write
- Pull requests: read and write

The separate credential allows pull requests and releases created by Release
Please to trigger the repository's normal workflows.

The npm trusted publisher for `ytptube-mcp` is tied to the `release.yml`
workflow filename. Update the publisher on npm before renaming that file.

## Stable releases

1. Squash-merge release-ready changes into `main`.
2. Release Please creates or updates one release pull request. It updates
   `package.json`, `package-lock.json`, and `.release-please-manifest.json`.
3. Review the generated version and notes and let the required checks pass.
4. Merge the release pull request.
5. Release Please creates the matching `v`-prefixed tag and GitHub Release.
6. The **Publish npm Package** workflow verifies the tag, package version, and
   default-branch source, runs the local verification script, and publishes the
   package to npm through trusted publishing.

Release Please derives version bumps from Conventional Commit subjects. Use
`fix:` for a patch, `feat:` for a minor release, and a breaking-change marker
for a major release. With squash merging, the pull request title becomes the
commit subject, so the **Lint PR title** workflow accepts the same commit types
configured for Release Please. To force an occasional version, include a
`Release-As: X.Y.Z` footer in the squash commit message.

## Prereleases

The Release Please configuration is intended for stable releases. A manually
published prerelease with a tag such as `v0.2.0-rc.1` on a `main` commit takes
its package version from the tag and is published under the npm `next` tag.

## Failure handling

If Release Please cannot create or update its pull request, verify that
`RELEASE_PLEASE_TOKEN` exists, has not expired, and has the documented
permissions. Then rerun the failed workflow.

If npm publication fails, fix the cause and rerun the failed job. npm rejects a
version that is already published.
