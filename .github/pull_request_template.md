## What this changes

<!-- One subject per pull request. Say what a developer profiling their application
     will be able to do, or stop having to do. -->

Closes #

## Packages

<!-- Which @apiprofiler/* packages this touches, e.g. core, express. -->

## Type

- [ ] Bug fix — **patch**
- [ ] New feature, existing code and configuration untouched — **minor**
- [ ] Breaking change — **major** (removed or renamed option, changed default, narrowed type, raised
      Node.js floor, dropped framework version)
- [ ] New profile schema version (`schemaVersion`)
- [ ] Documentation or tooling only

## Quality gate

```
npm run check
```

- [ ] `biome ci .` — lint and format clean
- [ ] `tsc -b` — sources and tests compile in strict mode
- [ ] `vitest run` — green, with the test count I expected

<details>
<summary>Output</summary>

```
```

</details>

## Tests

- [ ] A bug fix ships the test that fails without it
- [ ] A new feature ships tests for what it adds
- [ ] Anything that may not exist on Node.js 22.15 is covered by the CI matrix, and I said so below

## House rules

- [ ] The profiler still cannot break the application, change a response or block the request path
- [ ] Nothing new leaves the machine, and anything recorded goes through the masking rules
- [ ] The rules in [CONTRIBUTING.md](CONTRIBUTING.md) still hold for what I added

## Documentation

- [ ] The README is updated in this pull request _(new or changed option, panel or public API)_

## Notes for the reviewer

<!-- Trade-offs, anything left out on purpose, follow-up work. -->
