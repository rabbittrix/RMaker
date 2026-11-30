#!/bin/sh
# RMake USB kit - Linux launcher. Run with `sh` so it works even if the stick dropped the exec bit.
exec sh "$(dirname "$0")/rmake-unix.sh" "$@"
