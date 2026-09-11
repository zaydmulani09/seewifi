# seewifi

**Draw your home. Drop a router. Watch the actual waves.**

Built by **[Zayd Mulani](https://github.com/zaydmulani09)** · [@zaydmulani](https://x.com/zaydmulani) on X · live at **[seewifi.vercel.app](https://seewifi.vercel.app)**

[seewifi.vercel.app](https://seewifi.vercel.app) runs a live electromagnetic simulation of your apartment's WiFi on your GPU, in your browser. Drag the router and watch dead zones move. Flip to 5 GHz and watch it die at the second wall. Hit **Best spot** and it searches every position in your home. Switch to **Compare** to see what the usual "WiFi planner" heatmap would have told you — and where it's wrong.

![Your WiFi heatmap is lying to you](public/og.jpg)

No account, no upload, no server. The whole floor plan fits in the share link.

## What it actually computes

Every frame is a **2D finite-difference time-domain (FDTD)** solve of Maxwell's curl equations — the TM<sub>z</sub> polarisation on a Yee lattice (Yee, 1966), running as two WebGL2 fragment passes per time step (H ← curl E, then E ← curl H). The grid is sized to your GPU: typically ~1 million cells at 12 cells per wavelength for 2.4 GHz, a time step of ~30 picoseconds, and the animation you see is WiFi slowed down by a factor of a few hundred million.

Walls use the electrical properties from [ITU-R P.2040](https://www.itu.int/rec/R-REC-P.2040) (relative permittivity plus a conductivity that scales with frequency), so 5 GHz genuinely loses more in concrete than 2.4 GHz does. Metal is a perfect electric conductor. The domain is terminated with a graded, impedance-matched absorbing layer. A running mean of E<sub>z</sub>² gives the signal map; it's calibrated so a router reads −30 dBm at 1 m and corrected from cylindrical (2D) to spherical (3D) spreading.

### What it is not

It's a horizontal (or, in the side-view scenes, vertical) slice of a 3D world. There is no floor or ceiling bounce in plan view, no antenna pattern, no furniture you didn't draw, no people. The shapes — shadows, diffraction through door frames, waveguiding down corridors, standing-wave fringes, the signal climbing a stairwell — are the real thing. The dBm numbers are a well-informed estimate. Treat them as such.

### The "distance heatmap"

The **Compare** view shows what most WiFi planner apps compute: free-space path loss plus a fixed penalty per wall crossed along a straight line (concrete −12 dB, brick −8, drywall −3, wood −3, glass −2, metal −30). It cannot see reflections, diffraction or resonance. That's why it's smooth, and why it's wrong in exactly the places you care about.

### Finding the best spot

Simulating a router at every candidate position would be slow, so the search uses **Lorentz reciprocity**: the field a phone at X receives from a router at Y equals the field a router at X would deliver to Y. One solve per *phone* position (a lattice of ~20 points across the home), reading the result at every cell, gives a full-resolution map of how many phone positions each router location would serve. The router then flies to the winner and the main simulation shows the real result.

## Scenes

- **Concrete apartment** — hallway in the middle, doors shut, router hiding in the far bedroom (the default)
- **Studio**, **Open office**, **Concrete bunker**, **Faraday cage**, **Blank canvas**
- **Two-storey house · side view** and **Concrete townhouse · side view** — the same solver cut vertically, for "how do I get WiFi upstairs"

You can also **upload a floor-plan image**: dark lines become walls, then draw over anything it missed.

## Keys

`W` wall · `R` room · `D` freehand · `E` erase · `P` phone · `1`–`7` material · `Space` pause · `M` view · `F` band · `N` ping (one pulse) · `L` room readings · `[` `]` slow / fast · `O` best spot · `S` share · `X` save image · `Ctrl+Z` undo

## Running it

```bash
npm install
npm run dev      # http://localhost:5199
npm run build    # static site in dist/
```

Zero runtime dependencies. Vite + TypeScript + WebGL2. Needs `EXT_color_buffer_float` (every current desktop and mobile browser).

`tools/og.html` regenerates the social image and app icon from the live simulation (dev server only).

## Layout

```
src/
  sim/engine.ts      solver: grid planning, textures, the two update passes, calibration, GPU benchmark
  sim/shaders.ts     GLSL: H pass, E pass, renderer, distance model, stats readback
  sim/materials.ts   ITU-R P.2040 materials → FDTD coefficients
  sim/optimizer.ts   reciprocity-based placement search
  plan/walls.ts      vector floor plan → material grid, inside/outside flood fill
  plan/presets.ts    the scenes
  plan/encode.ts     floor plan ↔ URL (binary + deflate + base64url)
  plan/trace.ts      floor-plan image → wall bitmap
  app.ts             state, interaction, HUD, main loop
  ui/                export, toasts
```

## Credits

Designed, engineered and shipped by [Zayd Mulani](https://github.com/zaydmulani09) ([@zaydmulani](https://x.com/zaydmulani)). The numerics follow Kane Yee's 1966 finite-difference scheme; wall properties come from ITU-R P.2040. If this helped your WiFi, a star on the repo is the nicest thank-you.

## License

MIT © Zayd Mulani
