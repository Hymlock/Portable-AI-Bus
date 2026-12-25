'use strict';
const rows = [
  ['bus','Portable AI Bus','bundled','github.com/Hymlock/Portable-AI-Bus','MIT'],
  ['node','Node.js','OpenJS.NodeJS.LTS','nodejs.org','MIT','node.exe'],
  ['claude','Claude Code','@anthropic-ai/claude-code','www.npmjs.com/package/@anthropic-ai/claude-code','Anthropic terms','claude.exe'],
  ['codex','Codex','@openai/codex','www.npmjs.com/package/@openai/codex','Apache-2.0','codex.exe'],
  ['grok','Grok','@xai-official/grok','www.npmjs.com/package/@xai-official/grok','xAI terms','grok.exe'],
  ['other','Another assistant','manual',null,'Provider terms'],
  ['git','Git','Git.Git','git-scm.com','GPL-2.0','git.exe'],
  ['gh','GitHub CLI','GitHub.cli','cli.github.com','MIT','gh.exe'],
  ['code','VS Code','Microsoft.VisualStudioCode','code.visualstudio.com','Microsoft terms','Code.exe'],
  ['ext','Bus window for VS Code','vsix','github.com/Hymlock/Portable-AI-Bus/releases','MIT'],
  ['voice','Joint voice','python','github.com/SYSTRAN/faster-whisper','MIT'],
  ['hear','English hearing model','whisper','huggingface.co/Systran/faster-whisper-base.en','MIT'],
  ['cpp','C++ development kit','kit','visualstudio.microsoft.com/visual-cpp-build-tools/','Microsoft and individual package terms'],
  ['sky','Skyrim plugin add-on','git','github.com/CharmedBaryon/CommonLibSSE-NG','Project and dependency licences'],
  ['apk','Android app kit','kit','developer.android.com/studio#command-line-tools-only','Android SDK licence and OpenJDK terms'],
  ['exe','Windows program kit','kit','nsis.sourceforge.io','NSIS licences and MIT'],
  ['comfy','ComfyUI','portable','github.com/Comfy-Org/ComfyUI/releases/tag/v0.50.0','GPL-3.0','ComfyUI.exe'],
  ['pic','Picture generation','workflow','docs.comfy.org/tutorials','Workflow terms'],
  ['vid','Video generation','workflow','docs.comfy.org/tutorials','Workflow terms'],
  ['snd','Sound generation','workflow','docs.comfy.org/tutorials','Workflow terms'],
  ['ff','FFmpeg','Gyan.FFmpeg','ffmpeg.org','GPL build','ffmpeg.exe'],
  ['aud','Audacity','Audacity.Audacity','www.audacityteam.org','GPL','Audacity.exe'],
  ['blend','Blender','BlenderFoundation.Blender','www.blender.org','GPL','blender.exe'],
  ['lms','LM Studio','ElementLabs.LMStudio','lmstudio.ai','LM Studio terms','LM Studio.exe']
];
const components = [
  ['python','Python','Python.Python.3.12','www.python.org','PSF','python.exe'],
  ['msvc','Visual Studio Build Tools','Microsoft.VisualStudio.2022.BuildTools','visualstudio.microsoft.com','Microsoft terms','cl.exe'],
  ['cmake','CMake','Kitware.CMake','cmake.org','BSD-3-Clause','cmake.exe'],
  ['ninja','Ninja','Ninja-build.Ninja','ninja-build.org','Apache-2.0','ninja.exe'],
  ['vcpkg','vcpkg','git','github.com/microsoft/vcpkg','MIT','vcpkg.exe'],
  ['jdk','Java 17','EclipseAdoptium.Temurin.17.JDK','adoptium.net','GPL-2.0 with Classpath exception','javac.exe'],
  ['sdk','Android command-line tools','manual','developer.android.com/studio#command-line-tools-only','Android SDK licence','sdkmanager.bat'],
  ['nsis','NSIS','NSIS.NSIS','nsis.sourceforge.io','NSIS licences','makensis.exe'],
  ['electron','Electron','electron','www.npmjs.com/package/electron','MIT']
];
const kits = {cpp:['msvc','cmake','ninja','vcpkg'],apk:['jdk','sdk'],exe:['nsis','electron']};
const items = new Map([...rows,...components].map(([id,name,how,host,licence,exe]) =>
  [id,{id,name,how,source:host?'https://'+host:'',licence,exe,size:null}]));
items.get('comfy').size=1.9703159;
items.get('hear').size=0.14776951;
const catalog = () => rows.map(([id]) => ({...items.get(id)}));
module.exports = {items,kits,catalog};
