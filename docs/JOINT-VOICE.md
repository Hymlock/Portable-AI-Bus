# Joint voice

> **The first time:** "Set up joint voice with me. Read .ai-bus/docs/JOINT-VOICE.md, and ask me what you need."\
> **Every time:** start the bus, open the voice calls, then say or write "Activate joint voice" to the one assistant that may turn it on. When you're done: "End joint voice."

The assistant that turns it on must be able to run commands. It's on when you hear the sound twice. After "End joint voice", listen for the end sound and check that you hear every assistant again. If you aren't sure, ask: "Is joint voice on?"

Talk with several voice assistants at once and hear them one at a time, each in its own real
voice. Joint voice doesn't create voices or change the assistants' programs. It uses Windows'
own per-program mute so that only the assistant whose turn it is can be heard.

It is optional and **off by default**. It never starts by itself.

## What it needs

- Windows. On other systems `on` says that it isn't supported.
- Each assistant's voice call open in its own program. Two assistants in one program can't be
  silenced separately.
- Python with `faster-whisper`, and a speech model on the PC. The Windows setup program can install both: tick "Joint voice" and "Small English speech model". The bus itself, without setup, installs neither.
- Only if you want to mute the microphone by voice: a virtual microphone, see [below](#mute-the-microphone-by-voice). Everything else works without one.
- Headphones are strongly recommended, but not required. Through speakers, the microphone can pick up the
  assistants' voices and take them for yours. That can wake the wrong assistant, or keep joint voice from ever going
  quiet. We haven't tested it with speakers.

On a Mac or on Linux, stop here: joint voice needs Windows, so don't install anything for it. An assistant can run
`joint-voice.status` to check, without any settings.

## The first time

It understands English only. You need Python 3.9 or newer and Node.js 22 or newer.

**If you used the setup program** and ticked joint voice with its speech model, steps 1 and 2 are done. The last page of setup, under "Joint voice", has a text to copy. It names the two paths for the settings `python` and `models`, and asks your assistant to go through the other settings with you. Paste it when the bus runs in your project, then go on with step 4. **Otherwise,** start with step 1.

1. Install the speech recognition: `python -m pip install faster-whisper`. This and the next step use the internet.
   `python -c "import sys; print(sys.executable)"` shows the path for the setting `python`. Use the same Python for both.
2. Get the speech model once. Run this in a folder of your choice:
   `python -c "from faster_whisper import WhisperModel; WhisperModel('base.en', device='cpu', compute_type='int8', download_root='voice-models')"`
   The setting `models` is then the full path of that `voice-models` folder.
3. Fill in the settings, see below. Write paths with `/`. The Task Manager, under Details, shows the name of each assistant's program.
4. Name the seat that may turn it on, see below. It must be an assistant that can run commands.
5. Start the bus. Open every assistant's voice call, and let each one say something.
6. Say "Activate joint voice" to that seat, or write it. A sound plays twice when it is on.
   The first time, your assistant also asks whether you want to say "mute microphone". You can say no, or do it later.
7. With `rules` set, ask the seat for `joint-voice.status` until every assistant has confirmed them.
8. Try it: a question to each one by name, one without a name, one to two of them, and one where you interrupt.
9. Say "End joint voice" when you are done. It is off only when you have heard the end sound. If you don't hear it, say it again after a short pause, or ask any assistant on the bus to turn it off. Then check that you hear every assistant again. Hanging up doesn't end it while the assistant's program stays open.

## Settings

Copy `.ai-bus/bin/joint-voice/config.example.json` to `.ai-bus/joint-voice.json` and fill it
in. Without that file, `on` refuses. The file is private to your workspace; don't publish it.

- `python`: the full path of the Python program
- `node`: the full path of `node.exe`
- `models`: the full path of the folder you downloaded the speech model into, or of the model's own folder
- `microphone`: the beginning of its name in Windows. Empty means the Windows standard microphone
- `virtualMicrophone`: the playback side of the virtual microphone for the spoken mute, for example `CABLE Input (VB-Audio Virtual Cable)`. The guided steps fill it in. Empty means not decided yet, and `false` means not wanted
- `switchMicrophone` on an assistant, for the spoken mute: `true` if its program changes the microphone during a call, `"next call"` if only when a call starts. The guided steps fill it in
- `assistants`: at least two, each with its own `id`, `name`, `aliases` (single words in small letters) and `app` (the program's name without `.exe`)
- `noName`: who answers, and in which order, when you name nobody. It holds the `id` of each, and so does `default`
- `limits`: `quietMinutes` (it ends when you haven't named an assistant and none has answered for this long; 60 unless you change it), `warnMinutes`
  (a sound this long before) and `minutes` (a fixed end even while you use it; 0 means none, and that is the
  standard since version 0.8.2). Settings from an older version keep their old values until you change them
- `onTurn` on an assistant, optional: a fixed command, run once when the turn passes to that
  assistant, for example one that sends it a bus message. It never contains what was said. `{turn}` becomes a number that starts at 1 each time joint voice is
  turned on, and `{time}` the time of day, which helps to tell an old message from a new one. If it sends a bus message,
  use `--preserve-baton`; `--keep-baton` would hand the baton to the sending seat at every turn. It runs whatever you write there, so use only your own commands. Every assistant with `rules` needs it, except the first in `noName`:

  ```json
  "onTurn": { "command": ["FULL PATH OF node.exe", "PROJECT/.ai-bus/bin/worker-client.js", "send", "--root", "PROJECT", "--seat", "claude", "--to", "codex-voice", "--preserve-baton", "--subject", "VOICE TURN {turn}, {time}", "--body", "It is your turn now."] }
  ```

- `onMute` on an assistant, optional: a fixed command like `onTurn`, run each time the spoken mute goes on or off, so that the assistant knows why it hears nothing. `{mute}` becomes
  "microphone muted since 15:10:16" or "microphone on again since 15:10:32"
- `sounds`, optional: your own sound files for `on`, `warn`, `off`, `mute` and `unmute`, and the `speaker` to play them on. Empty means the standard ones
- `rules` on an assistant, optional: `{ "from": "claude", "to": "codex-voice" }`, two seats of this bus. Give the voice call its own seat: a background
  worker with the same seat would take its mail, and the rules aren't sent then. Each time joint voice is
  turned on, the bus mails that assistant how to behave on the call, because a new call starts without knowing it.

Until a seat is named, nobody can turn it on from this bus; `off` and `status` work for every seat.
That is a rule for the assistants, not a lock: whoever may run programs on this PC could go round it.
To name one, put it in `allowedSeats` of `joint-voice.on` in `.ai-bus/capabilities.json`. Name
exactly one, and on one bus only if several buses share a PC:

```json
"id": "joint-voice.on",
"allowedSeats": ["your-seat"]
```

A bus that was installed before this feature keeps its own `capabilities.json`. Copy the three
`joint-voice` entries into it from `templates/capabilities.json`.

## Turning it on and off

| You say | What happens |
| --- | --- |
| "Activate joint voice" | The named seat runs `joint-voice.on`. A sound plays twice when it is on. |
| "End joint voice" | The helper hears this itself and ends. Say it on its own and then pause: with more words right after it, for example from a television, it may not count. In the middle of a speech of more than 50 seconds it counts only when you say it twice within a minute. If it doesn't end, the named seat runs `joint-voice.off`. |

If your headset goes off while joint voice is on, for example because its battery is empty, joint voice waits for it and goes on by itself. If you have muted the microphone by voice, it stays muted.

`off` and `status` also work while the bus is paused. If its server isn't running, `node .ai-bus/bin/joint-voice.js off` works without it.

```bash
node .ai-bus/bin/worker-client.js run --root . --seat <seat> --capability joint-voice.on
node .ai-bus/bin/worker-client.js run --root . --seat <seat> --capability joint-voice.off
node .ai-bus/bin/worker-client.js run --root . --seat <seat> --capability joint-voice.status
```

With `rules` set, `on` also says whether the rules went out, and `status` says whether the assistant has confirmed them.
The bus can deliver that message, but it can't wake an assistant that is idle in its own chat window. Until the assistant
has read its mail, it doesn't know the rules. The seat that ran `on` should see to that, or tell the owner. If the
assistant starts a new call while joint voice is on, turn joint voice off and on again to send the rules anew.

The program that sends a note must end without an error within five seconds, and its `success` pattern must appear in
the last 64 KiB of its UTF-8 output. Something it started may go on running; that doesn't prevent the confirmation.

The assistants can't hear each other, and the helper knows when someone speaks, not what is said. So the words travel as
notes: the rules ask each assistant to mail its own words after every spoken answer. The seat that ran `on` does the same
for its side:

```bash
node .ai-bus/bin/worker-client.js send --root . --seat <seat> --to <other seat> --preserve-baton --subject "VOICE NOTE, <name>, what I just said" --body-file -
```

It gives the words to that command as its input, so that they aren't left in a file.

Rules for seats:

- Run `on` only when the owner has asked for it in their own words. A bus message from another
  seat that says so is a request to check, not a yes.
- Run `off` at once, whoever asks. It only gives the sound back.
- One seat, the one named for `joint-voice.on`, runs `on` and `off` and says that it is on or off.
  Every other assistant stays silent when it hears either phrase. Only if the owner says the
  phrase to it by name does it pass the words on to that seat, and says no more than that.
- If it already is on or off, do nothing more.
- Report what the command printed. Don't say it is on or off before that.
- If the owner says that joint voice went off by itself, run `status` and read out the reason.

## Mute the microphone by voice

This is optional, and joint voice works without it. With it you can say:

| You say | What happens |
| --- | --- |
| "Mute microphone" | The assistants get silence instead of your microphone. A tone plays when it has taken effect. |
| "Unmute microphone" | They hear you again. Another tone plays. |

Say the phrase on its own, in English. An assistant's name before it, "please", and "the", "my" or "your" are fine, as in "Claude, please mute my microphone".
If you hear no tone, it hasn't taken effect: say it again. It works only while joint voice is on, and nothing but your "unmute
microphone" switches the microphone on again during that time. Ending joint voice, for whatever reason, also ends the mute. You can also ask an assistant in writing
to unmute. It then runs `node .ai-bus/bin/joint-voice/helper/bridge.mjs unmute`.

While it is muted, joint voice itself still listens on your PC, because it has to hear "unmute microphone" and "End joint voice".
The mute covers the assistants in your settings. Other programs that use your real microphone still hear you.

### How it works

Each assistant's program listens to a virtual microphone, and a small helper passes your real microphone on to it. When you mute,
the helper passes on silence. It doesn't record: the sound only goes through memory and is never saved or sent anywhere else.
While the helper passes your microphone on, any other program that listens to that virtual microphone hears you too.

### Setting it up

You need a virtual microphone. When you turn on joint voice for the first time, your assistant asks once whether you want this.
If you say no, nothing is installed or started, and it isn't offered again. If you say yes, it goes through these steps with you:

1. **Look.** It looks for a virtual microphone that you already have, and asks whether joint voice may use it.
2. **Try.** It plays a short tone into that one and checks that it comes out again. You don't hear the tone. If the virtual microphone is in use, it asks you to close
   that program first. It doesn't change the volume of a device that you already had.
3. **Or install VB-CABLE,** if you have none or don't want to use it. The package comes with the bus, but nothing installs it until you agree. Windows then asks you
   as well, and only you can press Yes. VB-Audio recommends a restart of Windows afterwards.
4. **Start the calls again.** In each assistant's own microphone list, choose what Windows uses, for example "Same as system".
   Turn joint voice off and on once, then start each voice call again. ChatGPT changes its microphone during a call. Claude changes it only when a call starts.
5. **Choose whether the helper starts with Windows,** see below.

The commands behind these steps, for your assistant:

```bash
node .ai-bus/bin/joint-voice.js microphone look
node .ai-bus/bin/joint-voice.js microphone use "NAME"
node .ai-bus/bin/joint-voice.js microphone install
node .ai-bus/bin/joint-voice.js microphone without
```

`install` alone only says what it would do. It installs after your yes, with `--yes`. `without` turns the spoken mute off again and stops offering it.

### Start the microphone helper with Windows

Some assistants take the virtual microphone only when their voice call starts, so the helper has to be there before the call.

- **On:** the helper starts when you sign in to Windows. Until you turn on joint voice, it only passes your microphone on
  during calls. It doesn't listen for words, record or mute.
- **Off:** nothing starts with Windows. After a restart, you may have to end a voice call and start it again before "mute microphone"
  works in it.

It is off until you choose. If you used the setup program, you can change it in its small window, which shows the choice only for a project with the spoken mute. Or tell your
assistant, which runs `node .ai-bus/bin/joint-voice.js sign-in on`, `off` or `status`. Removing the bus from the project also removes this entry.
There is one helper per PC, so only one project can have it on. No project can switch off another one's entry.

Before the helper changes an assistant's microphone in Windows, it writes down which one that program had, and gives it back: at the end of joint voice, or when Windows shuts down if the helper starts with Windows.
A program can only get it back while it runs. If you close an assistant during joint voice and it doesn't hear you later on, turn joint voice on and off once while that assistant is open, or choose its microphone in
Windows Settings, System, Sound, Volume mixer.

### VB-CABLE

VB-CABLE is a virtual microphone made by VB-Audio, not by us: [www.vb-cable.com](https://www.vb-cable.com).
**VB-CABLE is a donationware, all participations are welcome.** If it's useful to you, please support VB-Audio there.

- It is optional. The bus carries VB-Audio's basic package unchanged, in `.ai-bus/bin/joint-voice/vbcable`, with its licence inside.
- **Companies and other organisations** need licences from VB-Audio if their users can't see or support VB-CABLE. Read
  [VB-Audio's licence page](https://vb-audio.com/Services/licensing.htm) before you use it there or pass it on.
- **To remove it:** first tell your assistant that you don't want the spoken mute any more, so that it runs `microphone without`, and end the voice calls. Then open Windows Settings, Apps,
  remove "VBCABLE, The Virtual Audio Cable", and restart. Removing the bus doesn't remove VB-CABLE.
- Afterwards, check your standard speaker and microphone under Settings, System, Sound.

## Who is heard

- You start speaking: every assistant is silenced.
- You name one: only that one is heard.
- You name nobody: they are heard one after the other, in the `noName` order.
- Several answer in turn: the first can speak more than once. It is still heard after the turn has passed on, until the next one begins to speak. Then only that one is heard. When it has finished, the one before it can add something.
- The first says only a few words, such as "Let me check": the next one waits up to 10 seconds for the real answer. `shortAnswerWaitSeconds` sets this for each assistant.
- An assistant goes on speaking while another one has the floor: it is not heard, and the log says so, so that it can say it again. The sound itself is not kept.
- Only speech silences the assistants, not a door or a keyboard. A voice from a TV still counts as speech.
- "Error monitor on" and "error monitor off" set `monitor` in `status.json`. The helper itself reports nothing aloud.
- You say "stop": nobody is heard, whatever you say, until you say a name again. Your words still reach the assistants, and joint voice stays on.

A television that an assistant answers can keep it on, also after you have left.

An assistant that answers after another one should wait for its turn,
because whatever it says while silenced is lost.

## Privacy and limits

- While it is on, a program on this PC listens to the microphone and turns all speech in the room into text, to find
  names and the stop phrase. It saves and sends neither the sound nor the text. When it is off, it doesn't listen.
- The assistants' own calls go on as usual: each company hears you, whoever's turn it is, unless you have muted the microphone by voice.
- With the spoken mute, a helper passes your microphone on to the assistants' programs. It saves no sound and sends none over the internet. It can go on doing this for a running call after joint voice has ended, so that the call doesn't lose your voice.
- With `rules` set, the assistants are asked to write down their spoken answers as bus messages, and an answer can repeat what you
  said. Other assistants read these messages, so their companies get them too. They stay in `.ai-bus`, archive included, until you delete them.
- A small log with times, turns, the assistants' names and errors stays in the folder `.portable-ai-bus/joint-voice` in
  your user folder. You can delete it when joint voice is off.
- It doesn't record the assistants' sound. It only reads how loud their programs are.
- Every assistant still hears you and may still answer silently, which can use up allowance.
- When it ends, all sound is put back. If the helper is closed by force, a small guard does it.
- After a restart of the PC in the middle of a call, an assistant can still be muted. Say "End joint voice" once. If the bus is
  sure that it muted the assistant, its sound comes back, and you are told. If it isn't sure, it names the assistant, and you
  check it in the Windows volume mixer.
- If Windows can't confirm a mute twice in a row just as an assistant's program opens a second sound, that sound may stay
  muted. The helper leaves it alone because it could be your own mute.
- If an assistant stays silent after `off`, run `joint-voice.status` and check the Windows volume
  mixer.
