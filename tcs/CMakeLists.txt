cmake_minimum_required(VERSION 3.20)

file(STRINGS "${CMAKE_CURRENT_SOURCE_DIR}/VERSION" TCS_VERSION LIMIT_COUNT 1)
project(tcs-toolchain VERSION ${TCS_VERSION} LANGUAGES NONE)

# ------------------------------------------------------------------ tools
find_package(Python3 3.10 REQUIRED COMPONENTS Interpreter)
find_program(CARGO cargo REQUIRED)
# Optional: when LLVM's mlir-opt is installed, every emitted .mlir is parsed by it.
find_program(MLIR_OPT NAMES mlir-opt mlir-opt-20 mlir-opt-19 mlir-opt-18 mlir-opt-17)

set(TCS_PY "${CMAKE_CURRENT_SOURCE_DIR}/python")
set(TCS_CARGO_TARGET "${CMAKE_BINARY_DIR}/cargo-target")
if(WIN32)
  set(TCS_EXE_SUFFIX ".exe")
endif()
set(TCSRT_BIN "${TCS_CARGO_TARGET}/release/tcsrt${TCS_EXE_SUFFIX}")

set(TCS_PY_ENV
  "PYTHONPATH=${TCS_PY}" "PYTHONHASHSEED=0" "PYTHONDONTWRITEBYTECODE=1")

# ------------------------------------------------------------ runtime (Rust)
file(GLOB_RECURSE TCSRT_SOURCES CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/runtime/src/*.rs")
add_custom_command(
  OUTPUT "${TCSRT_BIN}"
  COMMAND ${CMAKE_COMMAND} -E env "CARGO_TARGET_DIR=${TCS_CARGO_TARGET}"
          "${CARGO}" build --release --locked
          --manifest-path "${CMAKE_CURRENT_SOURCE_DIR}/runtime/Cargo.toml"
  DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/runtime/Cargo.toml"
          "${CMAKE_CURRENT_SOURCE_DIR}/runtime/Cargo.lock" ${TCSRT_SOURCES}
  COMMENT "Building tcsrt (Rust runtime)"
  VERBATIM)
add_custom_target(tcsrt ALL DEPENDS "${TCSRT_BIN}")

# ----------------------------------------------- compiler outputs (Python)
file(GLOB_RECURSE TCSC_SOURCES CONFIGURE_DEPENDS "${TCS_PY}/tcsc/*.py")
file(GLOB TCS_MODELS CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/models/*.tcsm")
set(TCS_IMAGES "")
set(TCS_MLIR "")
foreach(model IN LISTS TCS_MODELS)
  get_filename_component(name "${model}" NAME_WE)
  set(image "${CMAKE_BINARY_DIR}/images/${name}.tcsimg")
  set(mlir  "${CMAKE_BINARY_DIR}/mlir/${name}.mlir")
  add_custom_command(
    OUTPUT "${image}"
    COMMAND ${CMAKE_COMMAND} -E env ${TCS_PY_ENV}
            "${Python3_EXECUTABLE}" -m tcsc compile "${model}" -o "${image}" --opt O1
    DEPENDS "${model}" ${TCSC_SOURCES}
    COMMENT "tcsc: ${name}.tcsm -> ${name}.tcsimg"
    VERBATIM)
  add_custom_command(
    OUTPUT "${mlir}"
    COMMAND ${CMAKE_COMMAND} -E env ${TCS_PY_ENV}
            "${Python3_EXECUTABLE}" -m tcsc compile "${model}" -o "${mlir}" --emit mlir
    DEPENDS "${model}" ${TCSC_SOURCES}
    COMMENT "tcsc: ${name}.tcsm -> ${name}.mlir"
    VERBATIM)
  list(APPEND TCS_IMAGES "${image}")
  list(APPEND TCS_MLIR "${mlir}")
endforeach()
add_custom_target(images ALL DEPENDS ${TCS_IMAGES} ${TCS_MLIR})

# ------------------------------------------------------------------- tests
enable_testing()
set(TCS_TEST_ENV ${TCS_PY_ENV} "TCSRT=${TCSRT_BIN}")

function(tcs_test name label)
  add_test(NAME ${name} COMMAND ${ARGN} WORKING_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}")
  set_tests_properties(${name} PROPERTIES LABELS "${label}" ENVIRONMENT "${TCS_TEST_ENV}"
                       TIMEOUT 300)
endfunction()

tcs_test(unit_compiler   unit "${Python3_EXECUTABLE}" tests/test_compiler.py)
tcs_test(unit_sdk        unit "${Python3_EXECUTABLE}" tests/test_sdk.py)
tcs_test(unit_repro      unit "${Python3_EXECUTABLE}" tests/test_repro.py)
tcs_test(unit_agent_adapter unit "${Python3_EXECUTABLE}" tests/test_agent_adapter.py)

foreach(model IN LISTS TCS_MODELS)
  get_filename_component(name "${model}" NAME_WE)
  tcs_test(golden_${name} golden "${Python3_EXECUTABLE}" -m tcs_sdk golden check
           --models "${CMAKE_CURRENT_SOURCE_DIR}/models"
           --golden "${CMAKE_CURRENT_SOURCE_DIR}/golden"
           --runtime "${TCSRT_BIN}" --work "${CMAKE_BINARY_DIR}/golden-work"
           --only ${name})
endforeach()

tcs_test(diff_runtime_vs_reference differential "${Python3_EXECUTABLE}" tests/diff_runtime.py)
tcs_test(robust_runtime_rejects_bad_input differential "${Python3_EXECUTABLE}" tests/test_robustness.py)

if(MLIR_OPT)
  foreach(model IN LISTS TCS_MODELS)
    get_filename_component(name "${model}" NAME_WE)
    add_test(NAME mlir_parse_${name}
             COMMAND "${MLIR_OPT}" --allow-unregistered-dialect "${CMAKE_BINARY_DIR}/mlir/${name}.mlir")
    set_tests_properties(mlir_parse_${name} PROPERTIES LABELS "mlir")
  endforeach()
  message(STATUS "mlir-opt found (${MLIR_OPT}): emitted IR will be parsed by LLVM/MLIR")
else()
  message(STATUS "mlir-opt not found: skipping MLIR parse tests")
endif()

# ----------------------------------------------------------------- install
install(PROGRAMS "${TCSRT_BIN}" DESTINATION bin)
install(PROGRAMS packaging/tcsc packaging/tcs packaging/tcsc.cmd packaging/tcs.cmd DESTINATION bin)
install(DIRECTORY python/tcsc python/tcs_sdk DESTINATION lib/python
        PATTERN "__pycache__" EXCLUDE PATTERN "*.pyc" EXCLUDE)
install(DIRECTORY models/ DESTINATION share/tcs/models)
install(DIRECTORY golden/ DESTINATION share/tcs/golden)
install(FILES VERSION LICENSE NOTICE DESTINATION share/tcs)

# ------------------------------------------------------------------- cpack
set(CPACK_PACKAGE_NAME "tcs-toolchain")
set(CPACK_PACKAGE_VENDOR "Roberto de Souza")
set(CPACK_PACKAGE_CONTACT "rabbittrix@hotmail.com")
set(CPACK_PACKAGE_VERSION "${PROJECT_VERSION}")
set(CPACK_PACKAGE_DESCRIPTION_SUMMARY "TCS compiler, runtime and SDK")
set(CPACK_GENERATOR "TGZ;ZIP")
set(CPACK_INCLUDE_TOPLEVEL_DIRECTORY OFF)
set(CPACK_PACKAGE_FILE_NAME "tcs-toolchain-${PROJECT_VERSION}-${CMAKE_HOST_SYSTEM_NAME}")
include(CPack)
