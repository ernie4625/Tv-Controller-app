# CouchPilot

iPhone remote for Fire TV over home Wi-Fi. In development; not yet tested on a real TV.

| Part                                               | State                                 |
| -------------------------------------------------- | ------------------------------------- |
| Fire TV connection, keys, typing, app list, launch | Implemented, tested against a fake TV |
| Finding the TV, saved TV, automatic reconnect      | Implemented, tested against a fake TV |
| Remote screens                                     | Implemented, tested against a fake TV |
| Mac helper serving the remote to iPhones at home   | Implemented, not yet run on a Mac     |
| Native iPhone build                                | On hold, bundles without errors       |

The brief is in [`CLAUDE.md`](CLAUDE.md). `npm run check` runs every check; `npm run build:mac` builds the package for the Mac.
