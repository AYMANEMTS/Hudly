# Wake word ("Hey Hudly"), offline: Windows' own speech recognizer listens to the default mic,
# on this PC only. Started by wake.ts when the user turns it on; one line per event on stdout:
#   READY <culture>          listening
#   WAKE <confidence> <text> the wake phrase was heard
#   ERROR <message>
# Settings come from the environment (no quoting issues): HUDLY_WAKE_PHRASES ("a|b"),
# HUDLY_WAKE_MIN (0..1), HUDLY_WAKE_CULTURE (preferred, e.g. en-US), HUDLY_WAKE_WAV (tests: a file
# instead of the mic).
#
# A grammar with only the wake phrases would match any speech to them, so a dictation grammar
# competes with it: ordinary talk lands in dictation and is ignored.

$ErrorActionPreference = 'Stop'

Add-Type -ReferencedAssemblies System.Speech -TypeDefinition @"
using System;
using System.Globalization;
using System.Linq;
using System.Speech.Recognition;

public static class HudlyWake {
  static readonly object Out = new object();
  static SpeechRecognitionEngine engine;
  static float min;

  static void Say(string line) { lock (Out) { Console.Out.WriteLine(line); Console.Out.Flush(); } }

  public static void Start(string phrases, float minConfidence, string culture, string wav) {
    min = minConfidence;
    var all = SpeechRecognitionEngine.InstalledRecognizers();
    if (all.Count == 0) throw new Exception("No Windows speech recognizer is installed.");
    RecognizerInfo info = all.FirstOrDefault(r => r.Culture.Name == culture)
      ?? all.FirstOrDefault(r => r.Culture.TwoLetterISOLanguageName == "en")
      ?? all[0];
    engine = new SpeechRecognitionEngine(info);

    // The phrase said on its own (then the window opens and listens for the question). Allowing
    // words around it lets dictation win anyway, and only adds false alarms.
    var wake = new Grammar(new GrammarBuilder(new Choices(phrases.Split('|').Where(p => p.Trim() != "").ToArray())));
    wake.Name = "wake";
    engine.LoadGrammar(wake);
    var talk = new DictationGrammar();
    talk.Name = "talk";
    engine.LoadGrammar(talk);

    engine.SpeechRecognized += (s, e) => {
      if (e.Result.Grammar.Name == "wake" && e.Result.Confidence >= min)
        Say("WAKE " + e.Result.Confidence.ToString("0.00", CultureInfo.InvariantCulture) + " " + e.Result.Text);
    };
    if (wav != "") {
      engine.SetInputToWaveFile(wav);
      engine.RecognizeCompleted += (s, e) => Say("END");
    } else engine.SetInputToDefaultAudioDevice();
    engine.RecognizeAsync(RecognizeMode.Multiple);
    Say("READY " + info.Culture.Name);
  }
}
"@

try {
  $min = 0.6
  if ($env:HUDLY_WAKE_MIN) { $min = [float]::Parse($env:HUDLY_WAKE_MIN, [Globalization.CultureInfo]::InvariantCulture) }
  $culture = $env:HUDLY_WAKE_CULTURE
  if (-not $culture) { $culture = 'en-US' }
  $wav = $env:HUDLY_WAKE_WAV
  if (-not $wav) { $wav = '' }
  [HudlyWake]::Start($env:HUDLY_WAKE_PHRASES, $min, $culture, $wav)
} catch {
  $ex = $_.Exception
  while ($ex.InnerException) { $ex = $ex.InnerException }
  [Console]::Out.WriteLine('ERROR ' + $ex.Message)
  exit 1
}

# Recognition runs on its own threads; this one waits until wake.ts closes stdin (or kills us).
while ($null -ne [Console]::In.ReadLine()) { }
