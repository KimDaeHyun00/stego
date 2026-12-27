#include <fbjni/fbjni.h>
#include <jni.h>

#include "stegohighlightsOnLoad.hpp"

JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM* vm, void*) {
  return facebook::jni::initialize(vm, [] { margelo::nitro::stegohighlights::registerAllNatives(); });
}
