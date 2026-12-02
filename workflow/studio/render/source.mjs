const literal = value => JSON.stringify(value).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');

/** 六个特效组件的源码。渲染时写入渲染目录，可编辑。 */
export const effectsSource = `import React from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';

// 确定性伪随机：同一帧永远得到同一个值，保证 Remotion 渲染可复现。
const hash = (n) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const progress = (frame, fps, start, duration) => {
  const t = frame / fps;
  return (t - start) / Math.max(0.01, duration);
};

// ① 闪白：命中瞬间整屏白闪，两端渐隐。
const Flash = ({ start, duration, intensity }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const p = progress(frame, fps, start, duration);
  if (p < 0 || p > 1) return null;
  const alpha = intensity * (1 - Math.abs(p * 2 - 1));
  return <div style={{ position: 'absolute', inset: 0, background: '#ffffff', opacity: alpha, mixBlendMode: 'screen' }} />;
};

// ② 震屏：对整镜做位移抖动，末尾衰减归零。
const shakeTransform = (frame, fps, start, duration, intensity) => {
  const t = frame / fps;
  if (t < start || t > start + duration) return undefined;
  const k = 1 - (t - start) / duration;
  const amp = 14 * intensity * k;
  const x = (hash(frame * 1.7) - 0.5) * 2 * amp;
  const y = (hash(frame * 2.3 + 9) - 0.5) * 2 * amp;
  const r = (hash(frame * 3.1 + 5) - 0.5) * 0.6 * intensity * k;
  return 'translate(' + x.toFixed(2) + 'px, ' + y.toFixed(2) + 'px) rotate(' + r.toFixed(3) + 'deg)';
};

// ③ 胶片颗粒：SVG 湍流噪点，轻微闪烁。
const Grain = ({ intensity }) => {
  const frame = useCurrentFrame();
  const flicker = 0.75 + hash(frame * 1.3) * 0.25;
  return (
    <AbsoluteFill style={{ opacity: intensity * 0.85 * flicker, mixBlendMode: 'soft-light', pointerEvents: 'none' }}>
      <svg width="100%" height="100%" preserveAspectRatio="none">
        <filter id="grain-noise">
          <feTurbulence type="fractalNoise" baseFrequency="0.62" numOctaves="3" stitchTiles="stitch" />
          <feColorMatrix type="saturate" values="0" />
        </filter>
        <rect width="100%" height="100%" filter="url(#grain-noise)" />
      </svg>
    </AbsoluteFill>
  );
};

// ④ 故障：RGB 错位色条 + 横向切片位移。
const Glitch = ({ start, duration, intensity, seed }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const p = progress(frame, fps, start, duration);
  if (p < 0 || p > 1) return null;
  const strength = intensity * (0.4 + 0.6 * (1 - p));
  const bars = [0, 1, 2, 3, 4].map((i) => {
    const top = (hash(seed + i * 13 + frame * 0.05) * 100).toFixed(2);
    const h = (2 + hash(seed + i * 7) * 9).toFixed(2);
    const dx = ((hash(seed + i * 3 + frame) - 0.5) * 60 * strength).toFixed(2);
    const color = i % 3 === 0 ? 'rgba(255,0,90,0.55)' : i % 3 === 1 ? 'rgba(0,240,255,0.5)' : 'rgba(255,255,255,0.35)';
    return <div key={i} style={{ position: 'absolute', left: 0, right: 0, top: top + '%', height: h + '%', background: color, transform: 'translateX(' + dx + 'px)', mixBlendMode: 'screen', opacity: 0.8 * strength }} />;
  });
  return <AbsoluteFill style={{ pointerEvents: 'none' }}>{bars}</AbsoluteFill>;
};

// ⑤ 漏光：角落暖色光晕缓慢呼吸。
const LightLeak = ({ start, duration, intensity }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const local = (t - start) / Math.max(0.01, duration);
  if (local < 0 || local > 1) return null;
  const pulse = 0.55 + 0.45 * Math.sin(local * Math.PI);
  return (
    <AbsoluteFill
      style={{
        pointerEvents: 'none',
        opacity: intensity * pulse,
        mixBlendMode: 'screen',
        background: 'radial-gradient(60% 45% at 12% 8%, rgba(255,138,60,0.95) 0%, rgba(255,60,120,0.35) 42%, rgba(0,0,0,0) 72%)',
      }}
    />
  );
};

// ⑥ 粒子：确定性漂浮光点，按帧推进。
const Particles = ({ intensity, seed }) => {
  const frame = useCurrentFrame();
  const { height, fps } = useVideoConfig();
  const count = Math.round(34 * intensity) + 6;
  const dots = [];
  for (let i = 0; i < count; i += 1) {
    const speed = 12 + hash(seed + i * 5) * 26;
    const baseX = hash(seed + i * 11) * 100;
    const y = ((hash(seed + i * 17) * 100 - (frame / fps) * speed / height * 100) % 100 + 100) % 100;
    const size = 2.5 + hash(seed + i * 23) * 5;
    const twinkle = 0.35 + 0.65 * Math.abs(Math.sin(frame * 0.08 + i));
    dots.push(
      <div
        key={i}
        style={{
          position: 'absolute',
          left: baseX.toFixed(2) + '%',
          top: y.toFixed(2) + '%',
          width: size.toFixed(2) + 'px',
          height: size.toFixed(2) + 'px',
          borderRadius: '50%',
          background: '#ffcf6b',
          boxShadow: '0 0 ' + (size * 2.2).toFixed(1) + 'px rgba(255,176,60,1), 0 0 ' + (size * 4.5).toFixed(1) + 'px rgba(255,120,0,0.55)',
          filter: 'drop-shadow(0 0 1.5px rgba(60,30,0,0.8))',
          opacity: twinkle * intensity * 0.95,
        }}
      />
    );
  }
  return <AbsoluteFill style={{ pointerEvents: 'none' }}>{dots}</AbsoluteFill>;
};

// 把一镜的所有特效包在一起。effects 里每条：{ type, at, duration, intensity }
export const ShotEffects = ({ effects, children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const list = Array.isArray(effects) ? effects : [];
  const shake = list.find((e) => e.type === 'shake');
  const transform = shake ? shakeTransform(frame, fps, shake.at, shake.duration, shake.intensity) : undefined;
  return (
    <AbsoluteFill style={{ transform }}>
      {children}
      {list.map((e, index) => {
        const props = { key: e.type + index, start: e.at, duration: e.duration, intensity: e.intensity, seed: index * 97 + 13 };
        if (e.type === 'flash') return <Flash {...props} />;
        if (e.type === 'grain') return <Grain {...props} />;
        if (e.type === 'glitch') return <Glitch {...props} />;
        if (e.type === 'lightleak') return <LightLeak {...props} />;
        if (e.type === 'particles') return <Particles {...props} />;
        return null;
      })}
    </AbsoluteFill>
  );
};
`;

export function compositionSource(manifest) {
  const { width, height, fps, durationInFrames, options, shots, backgroundAudio, narrationAudio } = manifest;
  const blocks = shots.map(shot => {
    const visual = shot.visual;
    const playFrames = Math.min(shot.durationInFrames, visual.sourceFrames || shot.durationInFrames);
    const media = visual.kind === 'image'
      ? `<CanvasImage name="Image" src={staticFile(${literal(visual.src)})} style={{width: '100%', height: '100%', objectFit: ${literal(options.fit)}}} />`
      : `<Sequence name="Video" durationInFrames={${playFrames}}><Video name="Footage" src={staticFile(${literal(visual.src)})} muted objectFit=${literal(options.fit)} style={{width: '100%', height: '100%'}} /></Sequence>${playFrames < shot.durationInFrames ? `\n        <Sequence name="Hold last frame" from={${playFrames}} durationInFrames={${shot.durationInFrames - playFrames}}><Freeze frame={${playFrames - 1}}><Video name="Held footage" src={staticFile(${literal(visual.src)})} muted objectFit=${literal(options.fit)} style={{width: '100%', height: '100%'}} /></Freeze></Sequence>` : ''}`;
    const effectData = JSON.stringify(shot.effects || []).replaceAll('</', '<\\/');
    return `      <Sequence name=${literal(shot.scene)} from={${shot.from}} durationInFrames={${shot.durationInFrames}}>
        <ShotEffects effects={${effectData}}>
        ${media}
        ${shot.audio ? `<Audio name="Shot audio" src={staticFile(${literal(shot.audio.src)})} volume={${options.sfxVolume}} />` : ''}
        ${shot.voice ? `<Audio name="Narration" src={staticFile(${literal(shot.voice.src)})} volume={${options.voiceVolume ?? 1}} />` : ''}
        ${options.subtitles && shot.captions.length ? `<DraftCaptions captions={${literal(shot.captions)}} />` : ''}
        </ShotEffects>
      </Sequence>`;
  });
  return `import React from 'react';\nimport {AbsoluteFill, CanvasImage, Composition, Freeze, Sequence, registerRoot, staticFile} from 'remotion';\nimport {Audio, Video} from '@remotion/media';\nimport {DraftCaptions} from './DraftCaptions';\nimport {ShotEffects} from './Effects';\n\nexport const WorkflowVideo = () => (\n  <AbsoluteFill style={{backgroundColor: '#000000'}}>\n${blocks.join('\n')}\n    ${narrationAudio ? `<Audio name="Project narration" src={staticFile(${literal(narrationAudio.src)})} volume={${options.voiceVolume ?? 1}} />` : ''}\n    ${backgroundAudio ? `<Audio name="Background music" src={staticFile(${literal(backgroundAudio.src)})} volume={${options.bgmVolume}} loop durationInFrames={${durationInFrames}} />` : ''}\n  </AbsoluteFill>\n);\n\nconst Root = () => <Composition id="WorkflowVideo" component={WorkflowVideo} width={${width}} height={${height}} fps={${fps}} durationInFrames={${durationInFrames}} />;\nregisterRoot(Root);\n`;
}

export const captionsSource = `import React, {useMemo} from 'react';
import {useCurrentFrame, useVideoConfig} from 'remotion';

// Draft pages share each shot's timing. No speech recognition is performed.
export const DraftCaptions = ({captions}) => {
  const frame = useCurrentFrame();
  const {fps, width, height} = useVideoConfig();
  const fontSize = 34;
  const usableWidth = width * 0.84;
  const pages = useMemo(() => {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    context.font = '600 34px "Microsoft YaHei", "Noto Sans CJK SC", Arial, sans-serif';
    return captions.flatMap(caption => {
      const lines = []; let line = '';
      for (const character of Array.from(caption.text)) {
        if (character === '\\n' || (line && context.measureText(line + character).width > usableWidth - 28)) {
          lines.push(line); line = character === '\\n' ? '' : character;
        } else line += character;
      }
      if (line) lines.push(line);
      const count = Math.max(1, Math.ceil(lines.length / 2));
      return Array.from({length: count}, (_, index) => ({
        text: lines.slice(index * 2, index * 2 + 2).join('\\n'),
        startMs: caption.startMs + (caption.endMs - caption.startMs) * index / count,
        endMs: caption.startMs + (caption.endMs - caption.startMs) * (index + 1) / count,
      }));
    });
  }, [captions, usableWidth]);
  const time = frame / fps * 1000;
  const caption = pages.find(page => time >= page.startMs && time < page.endMs);
  if (!caption?.text) return null;
  return <div style={{position: 'absolute', left: '8%', right: '8%', bottom: Math.max(52, height * 0.15), textAlign: 'center', color: '#ffffff', fontFamily: '"Microsoft YaHei", "Noto Sans CJK SC", Arial, sans-serif', fontSize, fontWeight: 600, lineHeight: 1.45, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', letterSpacing: 0, textShadow: '0 2px 4px #000000', padding: '8px 14px', backgroundColor: 'rgba(0, 0, 0, 0.68)', borderRadius: 4}}>{caption.text}</div>;
};
`;

export function renderReadme(manifest) {
  return `# Editable Remotion composition

This folder contains the exact source and media snapshot used for the render.

- Composition: WorkflowVideo
- Resolution: ${manifest.width} x ${manifest.height}
- Frame rate: ${manifest.fps}
- Frames: ${manifest.durationInFrames}
- Captions: imported or adopted Caption[] timings take priority. Otherwise, subtitle or narration text uses planned shot timings as a draft. Long text is paged within its caption interval; verify alignment against the actual speech.
- Visuals: the locked final image or video takes priority. Otherwise, use the newest imported video per shot, then the newest imported image. Short videos hold their last frame. Longer videos are trimmed.
- Audio: original video audio is muted. Voice, music and sound effects use separate volume controls. The latest project-wide music track loops as BGM. The latest shot voice and SFX tracks start with the shot and are trimmed at its end. The latest project-wide voice track starts with the composition and does not loop. Legacy audio without an explicit role keeps the project-wide BGM or shot SFX default.
- Effects: each shot may carry a list of overlays (flash, shake, grain, glitch, lightleak, particles). They are rendered by ShotEffects in Effects.jsx. All effects are deterministic frame functions; no API calls are made.
- Cuts: hard cuts. The storyboard transition descriptions are not interpreted as effects.

Each shot has its own JSX Sequence in index.jsx. Edit timing and media there; edit caption styling in DraftCaptions.jsx and effects in Effects.jsx.

In a folder with the matching installed React, Remotion, @remotion/media, @remotion/bundler and @remotion/renderer dependencies (this workspace uses Remotion 4.0.545):

\`\`\`powershell
npx remotion studio index.jsx --public-dir=public
npx remotion render index.jsx WorkflowVideo video.mp4 --public-dir=public
\`\`\`

No API credentials are included.
`;
}
