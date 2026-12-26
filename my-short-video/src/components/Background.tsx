import React from 'react';
import {interpolate, random, useCurrentFrame, useVideoConfig} from 'remotion';
import {sceneBeats} from '../script';

/**
 * Procedural mood background: a cold-navy -> warm-amber color arc driven
 * directly by `sceneBeats` (writing=cold/irritated, pausing=transition,
 * settling=warm/reflective), a desk-lamp flicker confined to the cold
 * phase (a lamp that's already steady by the time the mood warms makes
 * more sense than one flickering throughout), floating dust motes, a
 * vignette, and a reseeded film-grain layer.
 *
 * Reconstructed from this project's own earlier version after a shared
 * branch's history was lost to a concurrent force-push; rebuilt from the
 * functional description on record rather than byte-identical source,
 * since the original file content wasn't preserved verbatim.
 */

const DUST_COUNT = 26;

const colorForSeconds = (t: number): {bg: string; glow: string} => {
	const writing = sceneBeats[0];
	const settling = sceneBeats[2];
	// 0 = fully cold (writing), 1 = fully warm (settling); pausing is the
	// linear transition between them.
	const warmth = interpolate(t, [writing.startSeconds, settling.startSeconds], [0, 1], {
		extrapolateLeft: 'clamp',
		extrapolateRight: 'clamp',
	});
	const coldBg = [10, 12, 24]; // deep navy
	const warmBg = [36, 24, 14]; // warm amber-brown
	const bg = coldBg.map((c, i) => Math.round(c + (warmBg[i] - c) * warmth));
	const coldGlow = [40, 60, 110];
	const warmGlow = [200, 140, 70];
	const glow = coldGlow.map((c, i) => Math.round(c + (warmGlow[i] - c) * warmth));
	return {
		bg: `rgb(${bg[0]}, ${bg[1]}, ${bg[2]})`,
		glow: `rgba(${glow[0]}, ${glow[1]}, ${glow[2]}, 0.35)`,
	};
};

export const Background: React.FC = () => {
	const frame = useCurrentFrame();
	const {fps, width, height} = useVideoConfig();
	const t = frame / fps;

	const {bg, glow} = colorForSeconds(t);

	// Desk-lamp flicker, confined to the cold (writing) phase only --
	// sine-based and deterministic, not noise, so it reads as a slightly
	// unstable old fixture rather than a glitch.
	const inWritingPhase = t < sceneBeats[0].endSeconds;
	const flicker = inWritingPhase
		? 0.85 + Math.sin(t * 9) * 0.07 + Math.sin(t * 23 + 0.6) * 0.03
		: 1;

	// Film grain: reseeded every 3 frames (not every frame) to avoid
	// strobing while still reading as organic.
	const grainSeed = Math.floor(frame / 3);

	const dustDots = new Array(DUST_COUNT).fill(0).map((_, i) => {
		const seed = `dust-${i}`;
		const baseX = random(`${seed}-x`) * width;
		const baseY = random(`${seed}-y`) * height;
		const speed = 6 + random(`${seed}-speed`) * 10;
		const drift = random(`${seed}-drift`) * 2 - 1;
		const y = (baseY - t * speed) % (height + 40);
		const x = baseX + Math.sin(t * 0.4 + seed.length) * drift * 12;
		const size = 1.2 + random(`${seed}-size`) * 2.2;
		const opacity = 0.15 + random(`${seed}-op`) * 0.25;
		return {x, y: y < 0 ? y + height + 40 : y, size, opacity};
	});

	return (
		<div style={{position: 'absolute', inset: 0, backgroundColor: bg, overflow: 'hidden'}}>
			{/* Desk-lamp glow, upper-left-of-center, flickering during the
			    cold/writing phase only. */}
			<div
				style={{
					position: 'absolute',
					left: '18%',
					top: '8%',
					width: '55%',
					height: '55%',
					borderRadius: '50%',
					background: `radial-gradient(circle, ${glow} 0%, transparent 70%)`,
					opacity: flicker,
					filter: 'blur(40px)',
				}}
			/>

			{/* Dust motes drifting upward through the lamp light. */}
			{dustDots.map((d, i) => (
				<div
					key={i}
					style={{
						position: 'absolute',
						left: d.x,
						top: d.y,
						width: d.size,
						height: d.size,
						borderRadius: '50%',
						background: '#fff',
						opacity: d.opacity,
					}}
				/>
			))}

			{/* Vignette. */}
			<div
				style={{
					position: 'absolute',
					inset: 0,
					background:
						'radial-gradient(ellipse at center, transparent 45%, rgba(0,0,0,0.55) 100%)',
					pointerEvents: 'none',
				}}
			/>

			{/* Film grain, reseeded every 3 frames. */}
			<svg style={{position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0.05}}>
				<filter id={`grain-${grainSeed}`}>
					<feTurbulence
						type="fractalNoise"
						baseFrequency="0.9"
						numOctaves={2}
						seed={grainSeed}
						stitchTiles="stitch"
					/>
				</filter>
				<rect width="100%" height="100%" filter={`url(#grain-${grainSeed})`} />
			</svg>
		</div>
	);
};
