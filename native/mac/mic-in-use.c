// BreakBuddy's call detection on macOS: prints "mic=<0|1> camera=<0|1>": whether any app is using
// an audio input device (a microphone) or a camera. It only asks Core Audio and Core Media I/O
// whether a device is running; it never opens a device or reads any audio or video, so it needs
// no microphone or camera permission.
// Built by scripts/build-helpers.js (a universal binary) and shipped in the app's Resources.
#include <CoreAudio/CoreAudio.h>
#include <CoreMediaIO/CMIOHardware.h>
#include <stdio.h>
#include <stdlib.h>

static int anyMicRunning(void) {
  AudioObjectPropertyAddress a = { kAudioHardwarePropertyDevices, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain };
  UInt32 size = 0;
  if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &a, 0, NULL, &size) != noErr) return -1;
  AudioObjectID *devs = malloc(size ? size : 1);
  if (!devs || AudioObjectGetPropertyData(kAudioObjectSystemObject, &a, 0, NULL, &size, devs) != noErr) return -1;
  int on = 0;
  for (UInt32 i = 0; i < size / sizeof(AudioObjectID); i++) {
    AudioObjectPropertyAddress s = { kAudioDevicePropertyStreams, kAudioDevicePropertyScopeInput, kAudioObjectPropertyElementMain };
    UInt32 ss = 0;
    if (AudioObjectGetPropertyDataSize(devs[i], &s, 0, NULL, &ss) != noErr || ss == 0) continue; // no input
    AudioObjectPropertyAddress r = { kAudioDevicePropertyDeviceIsRunningSomewhere, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain };
    UInt32 running = 0, rs = sizeof(running);
    if (AudioObjectGetPropertyData(devs[i], &r, 0, NULL, &rs, &running) == noErr && running) on = 1;
  }
  free(devs);
  return on;
}

static int anyCameraRunning(void) {
  CMIOObjectPropertyAddress a = { kCMIOHardwarePropertyDevices, kCMIOObjectPropertyScopeGlobal, kCMIOObjectPropertyElementMain };
  UInt32 size = 0, used = 0;
  if (CMIOObjectGetPropertyDataSize(kCMIOObjectSystemObject, &a, 0, NULL, &size) != kCMIOHardwareNoError) return -1;
  CMIOObjectID *devs = malloc(size ? size : 1);
  if (!devs || CMIOObjectGetPropertyData(kCMIOObjectSystemObject, &a, 0, NULL, size, &used, devs) != kCMIOHardwareNoError) return -1;
  int on = 0;
  for (UInt32 i = 0; i < used / sizeof(CMIOObjectID); i++) {
    CMIOObjectPropertyAddress r = { kCMIODevicePropertyDeviceIsRunningSomewhere, kCMIOObjectPropertyScopeWildcard, kCMIOObjectPropertyElementWildcard };
    UInt32 running = 0, got = 0;
    if (CMIOObjectGetPropertyData(devs[i], &r, 0, NULL, sizeof(running), &got, &running) == kCMIOHardwareNoError && running) on = 1;
  }
  free(devs);
  return on;
}

int main(void) {
  int mic = anyMicRunning();
  int camera = anyCameraRunning();
  if (mic < 0 && camera < 0) return 2;
  printf("mic=%d camera=%d\n", mic > 0, camera > 0);
  return 0;
}
