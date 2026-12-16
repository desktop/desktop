#  Development Environment Setup

## Setup

Refer to the specific instructions for each platform:

 - [macOS](./setup-macos.md)
 - [Windows](./setup-windows.md)
 - [Linux](./setup-linux.md)

Experimental support for building Desktop is also available for these platforms:

 - [ARM64](./building-arm64.md)

## Verification

Node.js 22.22.2 or newer in the 22.x line, 24.15.0 or newer in the 24.x line,
or 26.0.0 or newer, and npm 11.17.0 or newer are required. Use the recommended
Node.js version in `.nvmrc` for development.

Verify you have these commands available in your shell and that the found
versions look similar to the below output:

```shellsession
$ node -v
v24.19.0

$ npm -v
11.17.0

$ python --version
Python 3.9.x
```

There are also [additional resources](tooling.md) to configure your favorite
editor to work nicely with the GitHub Desktop repository.

## Building Desktop

First, create a fork of `desktop/desktop` and then clone the repository to your local machine. You'll need to be inside the repository in order to build the application locally.

The typical workflow to get up running is as follows:

* Run `npm ci` to get all required dependencies on your machine.
* Run `npm run build:dev` to create a development build in `dist/`.
* Run `npm start` to launch that build with Electron Forge. Changes will be
  compiled incrementally by esbuild in the background. Stylesheet changes are
  applied automatically; for code changes, reload the app (<kbd>Ctrl/Command+Alt+R</kbd>).

**Optional Tip**: On macOS and Linux, you can use `screen` to avoid filling your terminal with logging output:

```shellsession
$ screen -S "desktop" npm start # -S sets the name of the session; you can pick anything
$ # Your screen clears and shows logs. Press Ctrl+A then D to exit.
[detached]
$ screen -R "desktop" # to reopen the session, read the logs, and exit (Ctrl+C)
[screen is terminating]
```

Main-process changes are also compiled in the background. Type `rs` followed by
Enter in the terminal to restart the app. If no development build exists,
`npm start` creates one first. Re-run `npm run build:dev` after changing
packaged resources such as Git, native binaries, or static assets.

`npm run check:app` checks TypeScript for all app processes. Packaging commands
run this check automatically; the incremental development watcher only transpiles.

If you are using GitHub Enterprise with your development build of GitHub Desktop, you will need to follow a few extra steps to [authenticate properly](github-enterprise-auth-from-dev-build.md).

If you're still encountering issues with building, refer to our
[troubleshooting](troubleshooting.md) guide for more common
problems.

## Running tests

- `npm test` - Alias for `npm run test:unit`
- `npm run test:script` - Runs all script tests
- `npm run test:eslint` - Runs all eslint tests
- `npm run test:unit` - Runs all unit tests
  - Add `-- <file>` to only run tests in the specified file
  - Add `-- <directory>` to search for tests matching our test pattern in the given directory
  - Add `-- --test-name-pattern=<pattern>` to only match tests whose name matches the pattern
  - For more information on these and other arguments, see [Node CLI options](https://nodejs.org/api/test.html)

## Debugging

Electron ships with Chrome Dev Tools to assist with debugging, profiling and
other measurement tools.

1. Run the command `npm start` to launch the app
2. Under the **View** menu, select **Toggle Developer Tools**

When running the app in development mode,
[React Dev Tools](https://chrome.google.com/webstore/detail/react-developer-tools/fmkadmapgofadopljbjfkapdkoienihi?hl=en)
should automatically install itself on first start when in development mode.

## The Next Steps

You're almost there! Here's a couple of things we recommend you read next:

 - [Help Wanted](../../.github/CONTRIBUTING.md#help-wanted) - we've marked some
   tasks in the backlog that are ideal for external contributors
 - [Notes for Contributors](../process/notes-for-contributors.md) - some notes
   for new contributors getting started
