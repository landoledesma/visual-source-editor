# Changelog

## 0.1.3

- Let Open Preview open the active HTML file, choose another HTML file, or connect to a local development server.
- Explain how to recover when the development server cannot be reached.

## 0.1.2

- Add an extension icon and use the Visual Source Editor name throughout the command palette.
- Document editing static text in the preview and opening the element that renders dynamic content.
- Require a trusted workspace and tighten the local preview server and message bridge boundaries.

## 0.1.1

- Edit direct static text alongside nested elements without changing sibling nodes, classes or structure.
- Add Open Source to both preview toolbars and the command palette, preserving the previous command as an alias.
- Select the full source element on navigation, reuse its visible editor group and diagnose focus failures.
- Search workspace source files and open source documents, report workspace scope and require explicit choices for multiple candidates.
- Reject uncertain dynamic text mappings and incomplete file searches.
- Correct Astro UTF-8 offsets for accented text and emoji; add runtime and host-flow regression tests.

## 0.1.0

- Embedded preview for localhost development servers and static HTML.
- Runtime hover, selection, inline text editing, and floating typography toolbar.
- Safe source resolution for HTML, JSX, TSX, JavaScript JSX, and Astro.
- Source persistence through `WorkspaceEdit`, optional save for HMR, and editor undo support.
- Source reference command with explicit candidate selection for ambiguous matches.
