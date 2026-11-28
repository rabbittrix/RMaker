#include "app.hpp"
#include "config.hpp"
#include "util.hpp"

int run_app() {
    return util_ping() + APP_REVISION;
}