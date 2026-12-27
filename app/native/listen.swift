// Listening: the sound of the song that is playing, as a few numbers the window moves with.
//
//   {"id":5,"type":"listen","on":true}   starts; answers {} or {"error":"unsupported"|"tap…"|"device…"}
//   {"id":6,"type":"listen","on":false}  stops
//
// While on, about thirty times a second:
//   {"type":"sound","level":0.62,"pulse":0.8,"tempo":129.4,"chroma":[12 numbers],"bands":[29 numbers]}
// level is how loud, against the song's own recent loudest; pulse is the strength of an attack (a
// drum, a strummed chord) since the last message, 0 for none; tempo is beats per minute, 0 until it
// is clear; chroma is the energy of each pitch class from C to B, the loudest 1; bands is how strong the
// sound is from 50 Hz to 14 kHz, in equal steps of pitch, for the dog's meter. Silence sends
// {"type":"sound","quiet":true} once, and nothing more until the music comes back.
//
// It listens through a Core Audio process tap (macOS 14.2 and later) to the processes music plays
// from, and to no other: MusicKit's player service, which plays Moondog's whole Apple Music songs,
// the Music app, Spotify, Moondog's own window (previews and made tracks) and mpv, which NetEase
// plays through. macOS asks the listener once whether Moondog may record system audio. The sound
// never leaves this process: only the numbers above do, and nothing is kept.
import Accelerate
import CoreAudio
import Darwin
import Foundation

private let MUSIC_BUNDLES: Set<String> = ["com.apple.MediaPlayer.RemotePlayerService", "com.apple.Music", "com.spotify.client"]
// Moondog's window in the packaged app, and Electron's in development.
private let MUSIC_BUNDLE_PREFIXES = ["ai.audiofool.moondog", "com.github.Electron"]
private let MUSIC_EXECUTABLES: Set<String> = ["mpv"]

private func address(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
  AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
}
private func scalar<T>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ empty: T) -> T? {
  var where_ = address(selector), size = UInt32(MemoryLayout<T>.size), value = empty
  return AudioObjectGetPropertyData(object, &where_, 0, nil, &size, &value) == noErr ? value : nil
}
private func text(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> String? {
  var where_ = address(selector), size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
  var value: Unmanaged<CFString>?
  guard AudioObjectGetPropertyData(object, &where_, 0, nil, &size, &value) == noErr, let value else { return nil }
  return value.takeRetainedValue() as String
}
private let SYSTEM = AudioObjectID(kAudioObjectSystemObject)

/** The audio objects of the processes music plays from, in a stable order. */
private func musicProcesses() -> [AudioObjectID] {
  var where_ = address(kAudioHardwarePropertyProcessObjectList), size: UInt32 = 0
  guard AudioObjectGetPropertyDataSize(SYSTEM, &where_, 0, nil, &size) == noErr, size > 0 else { return [] }
  var all = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
  guard AudioObjectGetPropertyData(SYSTEM, &where_, 0, nil, &size, &all) == noErr else { return [] }
  let own = getpid()
  return all.filter { object in
    guard let pid = scalar(object, kAudioProcessPropertyPID, pid_t(-1)), pid > 0, pid != own else { return false }
    if let bundle = text(object, kAudioProcessPropertyBundleID), !bundle.isEmpty {
      if MUSIC_BUNDLES.contains(bundle) || MUSIC_BUNDLE_PREFIXES.contains(where: { bundle.hasPrefix($0) }) { return true }
    }
    var name = [CChar](repeating: 0, count: 256)
    return proc_name(pid, &name, UInt32(name.count)) > 0 && MUSIC_EXECUTABLES.contains(String(cString: name))
  }.sorted()
}

@available(macOS 14.2, *)
final class Listener {
  private let control = DispatchQueue(label: "moondog.listen")
  private let analysis = DispatchQueue(label: "moondog.listen.analysis", qos: .userInitiated)
  private let emit: (String) -> Void
  private var on = false
  private var processes: [AudioObjectID] = []
  private var output: AudioObjectID = 0
  private var tap: AudioObjectID = 0
  private var device: AudioObjectID = 0
  private var io: AudioDeviceIOProcID?
  private var hearing: Hearing?
  private var listening: [(AudioObjectPropertySelector, AudioObjectPropertyListenerBlock)] = []

  init(emit: @escaping (String) -> Void) { self.emit = emit }

  /** Starts, or answers why it could not. Processes that start or stop later, and a new output, rebuild the tap. */
  func start() -> String? {
    control.sync {
      guard !on else { return nil }
      on = true
      for selector in [kAudioHardwarePropertyProcessObjectList, kAudioHardwarePropertyDefaultOutputDevice] {
        let block: AudioObjectPropertyListenerBlock = { [weak self] _, _ in self?.refresh() }
        var where_ = address(selector)
        if AudioObjectAddPropertyListenerBlock(SYSTEM, &where_, control, block) == noErr { listening.append((selector, block)) }
      }
      let error = refresh()
      if error != nil { stopNow() }
      return error
    }
  }

  func stop() { control.sync { stopNow() } }

  private func stopNow() {
    guard on else { return }
    on = false
    for (selector, block) in listening { var where_ = address(selector); AudioObjectRemovePropertyListenerBlock(SYSTEM, &where_, control, block) }
    listening = []
    teardown()
    processes = []
  }

  // Runs on the control queue.
  @discardableResult private func refresh() -> String? {
    guard on else { return nil }
    let found = musicProcesses()
    let now = scalar(SYSTEM, kAudioHardwarePropertyDefaultOutputDevice, AudioObjectID(0)) ?? 0
    if found == processes, now == output, (tap != 0) == !found.isEmpty { return nil }
    teardown()
    processes = found
    output = now
    guard !found.isEmpty else { return nil }
    return build()
  }

  private func build() -> String? {
    let description = CATapDescription(stereoMixdownOfProcesses: processes)
    description.isPrivate = true
    description.muteBehavior = .unmuted
    description.name = "Moondog"
    var status = AudioHardwareCreateProcessTap(description, &tap)
    guard status == noErr else { tap = 0; return "tap\(status)" }
    guard let outputUID = text(output, kAudioDevicePropertyDeviceUID) else { teardown(); return "deviceOutput" }
    let aggregate: [String: Any] = [
      kAudioAggregateDeviceNameKey: "Moondog",
      kAudioAggregateDeviceUIDKey: "ai.audiofool.moondog.listen.\(UUID().uuidString)",
      kAudioAggregateDeviceMainSubDeviceKey: outputUID,
      kAudioAggregateDeviceIsPrivateKey: true,
      kAudioAggregateDeviceIsStackedKey: false,
      kAudioAggregateDeviceTapAutoStartKey: true,
      kAudioAggregateDeviceSubDeviceListKey: [[kAudioSubDeviceUIDKey: outputUID]],
      kAudioAggregateDeviceTapListKey: [[kAudioSubTapDriftCompensationKey: true, kAudioSubTapUIDKey: description.uuid.uuidString]],
    ]
    status = AudioHardwareCreateAggregateDevice(aggregate as CFDictionary, &device)
    guard status == noErr else { device = 0; teardown(); return "device\(status)" }
    let format = scalar(tap, kAudioTapPropertyFormat, AudioStreamBasicDescription())
    let rate = format.map { $0.mSampleRate > 0 ? $0.mSampleRate : 48_000 } ?? 48_000
    let hearing = Hearing(rate: rate) { [emit] message in DispatchQueue.main.async { emit(message) } }
    self.hearing = hearing
    let analysis = self.analysis
    status = AudioDeviceCreateIOProcIDWithBlock(&io, device, nil) { _, input, _, _, _ in
      // The IO thread only copies the samples, mixed to one channel; the analysis queue does the rest.
      let buffers = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: input))
      guard let first = buffers.first, first.mData != nil else { return }
      let interleaved = buffers.count == 1
      let channels = interleaved ? Int(max(first.mNumberChannels, 1)) : buffers.count
      let frames = Int(first.mDataByteSize) / MemoryLayout<Float>.size / (interleaved ? channels : 1)
      guard frames > 0 else { return }
      var mono = [Float](repeating: 0, count: frames)
      var scale = 1 / Float(channels)
      mono.withUnsafeMutableBufferPointer { out in
        let sum = out.baseAddress!
        if interleaved {
          let samples = first.mData!.assumingMemoryBound(to: Float.self)
          for channel in 0..<channels { vDSP_vsma(samples + channel, vDSP_Stride(channels), &scale, sum, 1, sum, 1, vDSP_Length(frames)) }
        } else {
          for buffer in buffers { if let data = buffer.mData { vDSP_vsma(data.assumingMemoryBound(to: Float.self), 1, &scale, sum, 1, sum, 1, vDSP_Length(frames)) } }
        }
      }
      analysis.async { hearing.feed(mono) }
    }
    guard status == noErr, let io else { teardown(); return "io\(status)" }
    status = AudioDeviceStart(device, io)
    guard status == noErr else { teardown(); return "start\(status)" }
    return nil
  }

  private func teardown() {
    if device != 0, let io { AudioDeviceStop(device, io); AudioDeviceDestroyIOProcID(device, io) }
    io = nil
    if device != 0 { AudioHardwareDestroyAggregateDevice(device) }
    device = 0
    if tap != 0 { AudioHardwareDestroyProcessTap(tap) }
    tap = 0
    // Analysis already queued finishes first; then the window hears the quiet, and nothing after it.
    if let old = hearing {
      hearing = nil
      let emit = self.emit
      analysis.async { old.stopped = true; DispatchQueue.main.async { emit(QUIET) } }
    }
  }
}

/**
 * The analysis, fed mono samples in order. Every 512 samples (about 11 ms) it measures loudness and the
 * spectral flux of the last 2048, which marks attacks; every eighth step the pitch classes of the last
 * 8192; once a second the tempo, from the autocorrelation of the last ten seconds of flux.
 */
final class Hearing {
  private let rate: Double
  private let send: (String) -> Void
  private let hop = 512, short = 2048, medium = 4096, long = 8192
  private let stepsPerMessage: Int
  private let shortFFT: FFT, mediumFFT: FFT, longFFT: FFT
  private let edges: [Double]
  private var loudest: Float = -20
  private var samples: [Float] = []
  private var pending = 0, steps = 0
  private var previous: [Float]
  private var flux: [Float] = []
  private var lastOnset = -1000
  private var peak: Float = -20
  private var pulse: Float = 0
  private var chroma = [Float](repeating: 0, count: 12)
  private var tempo = 0.0
  private var quietSteps = 0, quiet = true
  /** Set on the analysis queue when the tap goes, so samples still queued send nothing. */
  var stopped = false

  init(rate: Double, send: @escaping (String) -> Void) {
    self.rate = rate
    self.send = send
    stepsPerMessage = max(1, Int((rate / 512 / 30).rounded()))
    shortFFT = FFT(size: short)
    mediumFFT = FFT(size: medium)
    longFFT = FFT(size: long)
    edges = (0...BANDS).map { 50 * pow(14_000 / 50, Double($0) / Double(BANDS)) }
    previous = [Float](repeating: 0, count: short / 2)
  }

  private var stepRate: Double { rate / Double(hop) }

  func feed(_ input: [Float]) {
    if stopped { return }
    var at = 0
    while at < input.count {
      let take = min(hop - pending, input.count - at)
      samples.append(contentsOf: input[at..<(at + take)])
      at += take
      pending += take
      if pending == hop {
        pending = 0
        if samples.count > long { samples.removeFirst(samples.count - long) }
        if samples.count >= short { step() }
      }
    }
  }

  private func step() {
    steps += 1
    let recent = samples.suffix(short)
    var rms: Float = 0
    recent.withContiguousStorageIfAvailable { vDSP_rmsqv($0.baseAddress!, 1, &rms, vDSP_Length(short)) }
    let decibels = rms > 0 ? 20 * log10(rms) : -120
    // Silence: one message, then nothing until the music comes back.
    if decibels < -60 { quietSteps += 1 } else { quietSteps = 0 }
    if quietSteps > Int(stepRate / 2) {
      if !quiet { quiet = true; flux.removeAll(); tempo = 0; send(QUIET) }
      return
    }
    if quiet && decibels >= -55 { quiet = false }
    if quiet { return }

    // Attacks: the rise in log magnitude across the spectrum, picked where it peaks over the last second.
    let magnitudes = shortFFT.magnitudes(recent)
    var rise: Float = 0
    for k in 0..<magnitudes.count { let d = log1p(100 * magnitudes[k]) - log1p(100 * previous[k]); if d > 0 { rise += d } }
    previous = magnitudes
    flux.append(rise)
    if flux.count > Int(10 * stepRate) { flux.removeFirst(flux.count - Int(10 * stepRate)) }
    let k = flux.count - 4
    if k > 3 {
      let around = flux[(k - 3)...(k + 3)]
      let second = flux.suffix(Int(stepRate))
      let mean = second.reduce(0, +) / Float(second.count)
      let spread = sqrt(second.reduce(0) { $0 + ($1 - mean) * ($1 - mean) } / Float(second.count))
      if flux[k] == around.max(), flux[k] > mean + 1.2 * spread, steps - lastOnset > Int(0.1 * stepRate) {
        lastOnset = steps
        pulse = max(pulse, min(1, (flux[k] - mean) / max(3 * spread, 1e-6)))
      }
    }
    if steps % 8 == 0, samples.count >= long { chroma = pitchClasses(longFFT.magnitudes(samples.suffix(long))) }
    if steps % Int(stepRate) == 0 { tempo = beatsPerMinute() }

    // Loudness against the song's own recent loudest, which falls back 6 dB over ten seconds.
    peak = max(decibels, peak - Float(6 / (10 * stepRate)))
    if steps % stepsPerMessage == 0 {
      let level = min(1, max(0, (decibels - (peak - 30)) / 30))
      // Written by hand, so each number keeps two places and the line stays short.
      let classes = chroma.map { String(format: "%.2f", $0) }.joined(separator: ",")
      let bands = strengths().map { String(format: "%.2f", $0) }.joined(separator: ",")
      send(String(format: "{\"type\":\"sound\",\"level\":%.2f,\"pulse\":%.2f,\"tempo\":%.1f,\"chroma\":[%@],\"bands\":[%@]}", level, pulse, tempo, classes, bands))
      pulse = 0
    }
  }

  // How strong each band is, over the 36 dB below the song's own recent loudest band. Music thins out toward the
  // top, so each octave counts a little more than the one under it, and the high bands move as the low ones do.
  private func strengths() -> [Float] {
    guard samples.count >= medium else { return [Float](repeating: 0, count: BANDS) }
    let magnitudes = mediumFFT.magnitudes(samples.suffix(medium))
    let binHz = rate / Double(medium)
    let decibels = (0..<BANDS).map { band -> Float in
      let from = edges[band] / binHz, to = min(edges[band + 1] / binHz, Double(magnitudes.count - 1))
      guard to > from else { return -120 }
      var power: Float = 0
      // A low band is narrower than a bin, so each bin counts by how much of it the band covers.
      for bin in Int(from)...Int(to) {
        let share = min(to, Double(bin + 1)) - max(from, Double(bin))
        if share > 0 { power += Float(share) * magnitudes[bin] * magnitudes[bin] }
      }
      return 10 * log10(max(power, 1e-12)) + BAND_TILT * Float(log2(edges[band] / 1000))
    }
    loudest = max(decibels.max() ?? -120, loudest - Float(6.0 / 10 / 30))
    return decibels.map { min(1, max(0, ($0 - (loudest - 36)) / 36)) }
  }

  private func pitchClasses(_ magnitudes: [Float]) -> [Float] {
    let binHz = rate / Double(long)
    var classes = [Float](repeating: 0, count: 12)
    for bin in Int(100 / binHz)...min(Int(2000 / binHz), magnitudes.count - 1) {
      let midi = 69 + 12 * log2(Double(bin) * binHz / 440)
      classes[((Int(midi.rounded()) % 12) + 12) % 12] += magnitudes[bin] * magnitudes[bin]
    }
    let top = classes.max() ?? 0
    return top > 0 ? classes.map { $0 / top } : classes
  }

  // The lag where the flux best repeats itself, between 60 and 180 a minute, leaning gently toward 120,
  // refined between whole steps so the answer is not held to the step's coarse grid.
  private func beatsPerMinute() -> Double {
    guard flux.count >= Int(5 * stepRate) else { return 0 }
    let mean = flux.reduce(0, +) / Float(flux.count)
    let e = flux.map { max($0 - mean, 0) }
    let energy = e.reduce(0) { $0 + $1 * $1 }
    guard energy > 0 else { return 0 }
    func correlation(_ lag: Int) -> Float { var s: Float = 0; for i in lag..<e.count { s += e[i] * e[i - lag] }; return s }
    let shortest = Int(stepRate * 60 / 180), longest = Int(stepRate * 60 / 60)
    var best = 0, bestScore: Float = 0
    for lag in shortest...longest {
      let bpm = stepRate * 60 / Double(lag)
      let score = correlation(lag) * Float(exp(-0.5 * pow(log2(bpm / 120) / 0.9, 2)))
      if score > bestScore { bestScore = score; best = lag }
    }
    guard best > shortest, best < longest, correlation(best) / energy > 0.2 else { return 0 }
    let (a, b, c) = (correlation(best - 1), correlation(best), correlation(best + 1))
    let bend = a - 2 * b + c
    let offset = bend == 0 ? 0 : Double(0.5 * (a - c) / bend)
    return stepRate * 60 / (Double(best) + max(-0.5, min(0.5, offset)))
  }
}

// The window's meter has as many columns (BANDS in renderer/music-motion.mjs).
private let BANDS = 29
private let BAND_TILT: Float = 3

private let QUIET = #"{"type":"sound","quiet":true}"#

final class FFT {
  private let size: Int, log2n: vDSP_Length, setup: FFTSetup, window: [Float]
  init(size: Int) {
    self.size = size
    log2n = vDSP_Length(log2(Double(size)))
    setup = vDSP_create_fftsetup(log2n, FFTRadix(kFFTRadix2))!
    var window = [Float](repeating: 0, count: size)
    vDSP_hann_window(&window, vDSP_Length(size), Int32(vDSP_HANN_NORM))
    self.window = window
  }
  deinit { vDSP_destroy_fftsetup(setup) }
  func magnitudes(_ samples: ArraySlice<Float>) -> [Float] {
    var x = [Float](repeating: 0, count: size)
    vDSP_vmul(Array(samples), 1, window, 1, &x, 1, vDSP_Length(size))
    var real = [Float](repeating: 0, count: size / 2), imaginary = [Float](repeating: 0, count: size / 2)
    var result = [Float](repeating: 0, count: size / 2)
    real.withUnsafeMutableBufferPointer { r in
      imaginary.withUnsafeMutableBufferPointer { i in
        var split = DSPSplitComplex(realp: r.baseAddress!, imagp: i.baseAddress!)
        x.withUnsafeBufferPointer { $0.baseAddress!.withMemoryRebound(to: DSPComplex.self, capacity: size / 2) { vDSP_ctoz($0, 2, &split, 1, vDSP_Length(size / 2)) } }
        vDSP_fft_zrip(setup, &split, 1, log2n, FFTDirection(FFT_FORWARD))
        vDSP_zvabs(&split, 1, &result, 1, vDSP_Length(size / 2))
      }
    }
    return result
  }
}

/** The helper's one listener, if this Mac has process taps. Called on the main thread. */
enum Listening {
  private static var listener: AnyObject?
  static func set(_ on: Bool) -> String? {
    guard #available(macOS 14.2, *) else { return on ? "unsupported" : nil }
    let current = (listener as? Listener) ?? Listener { line in FileHandle.standardOutput.write(Data((line + "\n").utf8)) }
    listener = current
    if on { return current.start() }
    current.stop()
    return nil
  }
}
