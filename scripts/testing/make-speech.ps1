# Generates a 16 kHz / 16-bit / mono WAV of English TTS used by the STT tests.
#   powershell -File scripts\testing\make-speech.ps1 [-OutFile path]
param(
  [string]$OutFile = "$env:TEMP\vt-speech.wav"
)
Add-Type -AssemblyName System.Speech
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SetOutputToWaveFile($OutFile, $fmt)
$s.Speak('Hello. This is a voice typing test. The quick brown fox jumps over the lazy dog.')
$s.Dispose()
Write-Host "wrote $OutFile"
