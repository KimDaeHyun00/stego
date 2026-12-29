set(T3_REPO_ROOT "${CMAKE_CURRENT_LIST_DIR}/../../../../..")
set(T3_GHOSTTY_JNILIBS "${T3_REPO_ROOT}/apps/mobile/modules/stego-terminal/android/src/main/jniLibs")

add_library(t3-ghostty-vt SHARED IMPORTED)
set_target_properties(
  t3-ghostty-vt
  PROPERTIES IMPORTED_LOCATION "${T3_GHOSTTY_JNILIBS}/${ANDROID_ABI}/libghostty-vt.so"
)

target_include_directories(
  StegoTerminal
  PRIVATE "${T3_REPO_ROOT}/native/libghostty-vt/include"
)

target_link_libraries(StegoTerminal t3-ghostty-vt log)

# StegoTerminal is linked into NitroUIRuntime as a STATIC archive without --whole-archive,
# so lld drops StegoTerminalJni.cpp.o because its Java_* JNI exports are only resolved via dlsym.
target_sources(
  NitroUIRuntime
  PRIVATE "${CMAKE_CURRENT_LIST_DIR}/src/main/cpp/StegoTerminalJni.cpp"
)
target_include_directories(
  NitroUIRuntime
  PRIVATE "${T3_REPO_ROOT}/native/libghostty-vt/include"
)
target_link_libraries(NitroUIRuntime PRIVATE t3-ghostty-vt log)
