# Contributing

This is a personal project, openly published. It is not a community project.

- **Bug reports and suggestions are welcome** through the issue tracker. For a bug, please attach the diagnostic report (Settings, About, Show diagnostic report). It contains no page text.
- **Code contributions are by invitation only.** If you have been invited, every commit needs a Developer Certificate of Origin sign-off (`git commit -s`). Pull requests are reviewed line by line, and no dependency is added without approval.
- **Forks must use a different name and icon.** The GPL covers the code, not the name. Copies must not pass themselves off as this extension.

## Building

```
npm ci --ignore-scripts
npm run verify        # tests, build, bundle checks
```

Then open `chrome://extensions`, turn on Developer mode, and choose "Load unpacked" on the `dist` folder.
