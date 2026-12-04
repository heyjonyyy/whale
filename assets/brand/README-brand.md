# Whale brand assets

The logo is "D4", a minimal whale breaching: a body stroke and a waterline. The strokes have round caps. The color is `#1e2327` on light backgrounds and `#e6edf3` on dark backgrounds. The wordmark is Space Grotesk 500 converted to outlines, so it does not need the font installed.

## Files

| File | Use |
| --- | --- |
| `whale-logo.svg` / `.png` | Horizontal logo (mark and "whale") for light backgrounds |
| `whale-logo-light.svg` / `.png` | The same logo for dark backgrounds |
| `whale-mark.svg` / `whale-mark-light.svg` | The mark alone, on a transparent background |
| `whale-mark-512.png` | The mark as a transparent PNG |
| `favicon.svg` | Vector favicon that changes color in dark mode |
| `favicon.ico` | 16, 32 and 48 px, for older browsers |
| `favicon-32.png` | PNG favicon |
| `apple-touch-icon.png` | 180 by 180, for iOS |
| `icon-192.png`, `icon-512.png` | PWA icons, listed in `site.webmanifest` |
| `site.webmanifest` | Web app manifest |
| `social-preview.png` / `.svg` | 1280 by 640, for Open Graph and the GitHub social preview |
| `avatar-500.png` | Square avatar for a GitHub organization, Ko-fi, X and similar |

## GitHub README

The logo follows the reader's light or dark theme:

```html
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/whale-logo-light.svg">
    <img alt="Whale" src="assets/brand/whale-logo.svg" width="280">
  </picture>
</p>
```

## Site `<head>`

```html
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">
<meta name="theme-color" content="#ffffff">
<meta property="og:image" content="https://mywhalewallet.com/social-preview.png">
<meta property="og:image:width" content="1280">
<meta property="og:image:height" content="640">
<meta name="twitter:card" content="summary_large_image">
```

The site at `../../site` keeps its own pair of `theme-color` tags, one for light and one for dark, in place of the single tag above. Its Content-Security-Policy in `site/_headers` allows `manifest-src 'self'` so that browsers load the manifest.

## GitHub social preview

This cannot be set from the code. In the repository, open **Settings**, then **General**, then **Social preview**, select **Edit**, then **Upload an image**, and upload `social-preview.png`.
