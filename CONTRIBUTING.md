# Contributing

Thank you for helping improve Auto YouTube Clipper.

## Before opening a pull request

1. Fork the repository and create a focused branch.
2. Install dependencies with `npm install`.
3. Copy `.env.example` to `.env` and use only test/development credentials.
4. Make the smallest coherent change and add tests for behavior changes.
5. Run:

   ```bash
   npm run lint
   npm test
   ```

6. Review the staged diff for personal information, tokens, cookies, media,
   browser profiles, local paths, and generated output.

## Pull requests

Explain the problem, the approach, and how the change was tested. Keep unrelated
formatting or dependency changes out of the same pull request. Screenshots are
useful for visible UI changes, but must contain only dummy data.

## Legal and platform safety

Do not contribute features intended to bypass access controls, platform
protections, copyright restrictions, or account safeguards. Tests and examples
must use synthetic identifiers and media you are allowed to redistribute.
