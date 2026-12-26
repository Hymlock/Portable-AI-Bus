'use strict';
// The words of the checklist. Sizes, sources and licences come from the engine, models from the model list.
// p = needs this item, ai = command to sign in, own = the user installs it, use = where its models belong
const GROUPS = [
  { t: 'The bus', d: 'These two are always installed.', i: [
    { id: 'bus', n: 'Portable AI Bus', d: 'Lets your AI assistants leave each other messages and share the work on one project.', req: 1, s: 0.4 },
    { id: 'node', n: 'Node.js', d: 'The bus runs on it.', req: 1 }] },
  { t: 'Your assistants', d: 'Choose at least one. The bus isn\'t limited to the ones named here.', i: [
    { id: 'claude', n: 'Claude Code', d: 'By Anthropic. Can also work in the background.', ai: 'claude auth login' },
    { id: 'codex', n: 'Codex', d: 'By OpenAI. Can also work in the background.', ai: 'codex login' },
    { id: 'grok', n: 'Grok', d: 'By xAI. Can also work in the background.', ai: 'grok login' },
    { id: 'other', n: 'Another assistant', d: 'Any other AI assistant that can run commands on your computer. You install it yourself, and it works in its own window.', ai: 1, own: 1 }] },
  { t: 'Useful with the bus', i: [
    { id: 'git', n: 'Git', d: 'Saves every version of your work, so you can go back.' },
    { id: 'gh', n: 'GitHub CLI', d: 'Publishes your work on GitHub.' },
    { id: 'code', n: 'VS Code', d: 'An editor for your project files.' },
    { id: 'ext', n: 'Bus window for VS Code', d: 'Shows the bus inside VS Code.', p: 'code', s: 0 },
    { id: 'voice', n: 'Joint voice', d: 'Talk with two or more voice assistants in one conversation and hear them one at a time. Each needs its own app. English only. Installs Python and faster-whisper, and Microsoft\'s Visual C++ runtime if it is missing.' },
    { id: 'hear', n: 'Small English speech model', d: 'Joint voice needs a speech model to hear who you are talking to.', p: 'voice', m: 1 }] },
  { t: 'Building kits', d: 'Each kit is separate. Take only the ones for things you want to build.', i: [
    { id: 'cpp', n: 'C++ development kit', d: 'For building programs, libraries and game plugins in C++. Microsoft\'s C++ Build Tools, CMake, Ninja and vcpkg. This one can take an hour or more, so let it finish.' },
    { id: 'sky', n: 'Skyrim plugin add-on', d: 'CommonLibSSE-NG, the library for making Skyrim plugins. Uses the C++ development kit.', p: 'cpp' },
    { id: 'apk', n: 'Android app kit', d: 'For making APK files. Setup installs Java. Download Google’s command-line tools yourself and accept the license on Google’s page. Tick this kit separately; it is not chosen by Tick all tools.' },
    { id: 'exe', n: 'Windows program kit', d: 'NSIS and Electron, for making setup files and EXE programs.' }] },
  { t: 'Create with AI on this computer', d: 'Models are optional and never ticked for you. You can add them later.', list: 1, i: [
    { id: 'comfy', n: 'ComfyUI', d: 'The workshop that runs picture, video and sound models. Comes with its Manager and add-ons, and Microsoft\'s Visual C++ runtime if it is missing.' },
    { id: 'pic', n: 'Picture generation', d: 'Ready-made picture workflows for ComfyUI.', p: 'comfy', use: 'picture' },
    { id: 'vid', n: 'Video generation', d: 'Ready-made video workflows for ComfyUI.', p: 'comfy', use: 'video' },
    { id: 'snd', n: 'Sound generation', d: 'Ready-made music and voice workflows for ComfyUI.', p: 'comfy', use: 'sound' }] },
  { t: 'Other programs', i: [
    { id: 'ff', n: 'FFmpeg', d: 'Converts and cuts video and sound.' },
    { id: 'aud', n: 'Audacity', d: 'Records and edits sound.' },
    { id: 'blend', n: 'Blender', d: '3D modelling and animation.' },
    { id: 'lms', n: 'LM Studio', d: 'Runs text models on your own computer. No model is included.' }] }];
