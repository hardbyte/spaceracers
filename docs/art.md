# Art and sound

The four painted illustrations are original AI-generated artwork for Space Racers. The game draws its ships, circuits, stations, particles, menus and maps separately using SVG, HTML and Canvas. The music and sound effects are synthesised at runtime using the Web Audio API.

The Starmap, Aga and Christchurch [Classic assets](../web/classic-assets/) come from the earlier Rust game, SpaceRaceRS. The Classic loader uses the skin specified by each Tiled map. The Christchurch map's editor preview refers to Aga, so its own declared skin takes precedence.

Barlow and Barlow Condensed are bundled from [Fontsource](https://fontsource.org/fonts/barlow) under the [SIL Open Font License](../web/fonts/OFL.txt).

## Classic course restoration

Sydney Harbour and Swish use collision geometry traced from the original 2015 SpaceRace maps. The importer reads the launch and finish from the coloured regions in each mask, then simplifies the collision outlines into Tiled polygons at the original pixel dimensions. The upstream source and MIT license are recorded in [the asset notices](../web/classic-assets/maps/NOTICES.txt).

- Sydney Harbour uses a 1499 × 1429 collision mask and a [new SVG chart](../web/classic-assets/sydney.svg) drawn for this site. The source is the [archived Sydney mask](https://github.com/lmccalman/spacerace/blob/f0438efe08a4ec5e259b329a3b89982af27f9e35/maps/spacerace-sydney.png).
- Swish uses the 1500 × 1078 collision mask from the 2015 NICTA winter retreat. The bundled `testmap_skin.png` from the Rust game is byte-identical to the original Swish artwork, SHA-256 `f7f51101ae3643726efafcae39123045272bcbede99202b00c06a02d8fa01451`. [Retreat mask](https://github.com/lmccalman/spacerace/blob/33cf21fb76d8d1f53894da838792a1e270c02210/maps/etd-winter-retreat-2015/swish.png) · [Retreat skin](https://github.com/lmccalman/spacerace/blob/33cf21fb76d8d1f53894da838792a1e270c02210/maps/etd-winter-retreat-2015/swish_skin.png) · [SpaceRaceRS skin](https://github.com/hardbyte/spaceracers/blob/6beda3603389a3faed8370dee20d2e715dbd9520/spacerace-server/assets/testmap_skin.png)

Run these commands from the repository root to regenerate the two TMX files and refresh the shoreline in the checked-in Sydney chart. The pinned URLs serve PNGs directly. The importer checks their SHA-256 hashes before using them.

```sh
npm ci
mkdir -p output/retreat
curl -fsSL https://raw.githubusercontent.com/lmccalman/spacerace/f0438efe08a4ec5e259b329a3b89982af27f9e35/maps/spacerace-sydney.png \
  -o output/retreat/spacerace-sydney.png
curl -fsSL https://raw.githubusercontent.com/lmccalman/spacerace/33cf21fb76d8d1f53894da838792a1e270c02210/maps/etd-winter-retreat-2015/swish.png \
  -o output/retreat/swish.png
node scripts/import-retreat-maps.mjs
```

## Blood Cup

[web/art/blood.png](../web/art/blood.png)

The second season uses a red ringed planet, three racing ships and an orange
moving barrier. The lead ship dives for a crystal at the edge of the banner
text. The title and replay button are rendered separately so they stay legible
on narrow displays.

## Title screen

[web/art/solstice.png](../web/art/solstice.png)

> Create a spectacular polished illustrated KEY ART BACKGROUND for an original futuristic antigravity arcade racing video game. Widescreen, 16:9 landscape panoramic composition. Full bleed artwork ONLY, absolutely NO text or interface anywhere. Distinctive retro 1990s Japanese sci-fi anime racing poster quality, screenprinted graphic design, confident fine dark ink contours, strong dramatic flat cel-shaded shadow shapes, rich subtle halftone and paper grain. Deep midnight blue and ultramarine, luminous sky blues with hot tangerine, vermilion and butter-yellow sunlit highlights. Vibrant, sophisticated, crisply detailed painted illustration, not photoreal or 3D. The composition is CRITICAL to use as a title menu background. The LEFT 41% of the frame is quiet uninterrupted very dark navy and deep indigo shadow, with sparse tiny flecks of stars, subtle distant cliffs in deep shadow at bottom left; will have a logo and buttons OVERLAID later by us, so no bright detail there. No actual lettering or logos. On the RIGHT side: huge dynamic foreground racing spacecraft going at extreme speed, shown at dramatic low rear three-quarter chase angle from above and behind, the nose pointing away diagonally left slightly up toward the horizon at center, rear engines closest to viewer toward bottom right, hurtling on a banked elevated dark blue racetrack curving to the left into the distance. This one featured ship should fill most of the right half, extending from x=48% y=50% to x=94% y=77%. Beautiful readable unique industrial design, sleek and wide, low aggressive arrowhead wedge with two swept-back stabilizer fins, heavily foreshortened, pearl WHITE ceramic body plates with racing orange and red livery stripes and small black panel details, dark tinted canopy, two blazing rectangular cyan-white thrusters with long electric blue streaks reaching out of the right edge. White and orange speed streaks and striped guard rails on the track. A tiny distant rival silhouette far ahead. Beyond the ship, a stunning alien high alpine mountainscape with a radiant golden orange sunset low on the horizon, distant narrow sci-fi towers and viaducts, layers of blue mountain crags edged with warm sunlight and wispy clouds. In the upper RIGHT sky a magnificent huge partially visible blue planet with a radiant pale peach rim and thin sweeping diagonal planetary rings, wisps of stars, rich dark navy sky transitioning into saturated blue and coral near the horizon. Compose the art like a premium game cover with dynamic diagonal perspective and epic sense of place. No border, no panels, no text, no letters, no words, no HUD, no icons, no watermark, no logos.

## Circuit Series

[web/art/duel.png](../web/art/duel.png)

> Make a new original ultrawide landscape 3:1 aspect ratio key-art illustration meant for a panoramic website banner about an AI spacecraft racing league. Full bleed art ONLY, no letters or interface or graphic design elements. Premium 1990s hand-painted Japanese sci-fi racing anime poster aesthetic: deep ink outlines with precise mechanical details and confident cel shading, strong shaped reflections, subtle vintage screenprint texture. Very dynamic close racing action in space, ASYMMETRIC composition. All of the action is on the RIGHT HALF IN A SHALLOW HORIZONTAL BAND across the middle of the frame between heights 28 and 72 percent. Two low, streamlined, razor sharp, sleek arrowhead antigravity racing spaceships side by side coming towards the viewer and slightly towards the left at a very dynamic three quarter front view, speeding at extreme speed on a banked blue orbital racetrack. Foreground ship, center at x=74%, is mostly VERMILION ORANGE with cream white stripes and a black cockpit, steep sweptback fins and sapphire engine contrails extending to the right edge. Second ship to its upper left, x=55%, in brilliant CYAN and midnight blue with lemon highlights, a different twin-pronged shape. Show both long sleek noses in detail, beautiful gleaming paint, accurate industrial panel lines. Track guard rails, long streaks of light and distant metal city structures on the far right. A hint of a huge ringed golden planet arcing in the distance, faint warm sun flare behind the craft and vast star spangled navy sky. The LEFT 40 percent is largely empty dark midnight navy that fades into the artwork on the right, sparse faint stars. Allow cropping of top and bottom 20% of frame. Like dramatic professional game cover. No logos or lettering, no text, no watermarks, no frames, no logos, no UI, no humans.

## Salvage Cup

[web/art/salvage.png](../web/art/salvage.png)

> Create spectacular ORIGINAL ultra-wide panoramic 3:1 landscape key art for a competitive video game website banner. Artwork only, NO text or logos. Hand-painted 1990s Japanese science fiction anime space-racing poster in deep midnight/ultramarine blue, brilliant turquoise light, and glowing saturated golden-orange, high-contrast cel shading with hand-inked mechanical details, sparse understated halftone paper grain. Extremely strong graphic silhouette and dynamic composition. The scene is a dramatic high-speed salvage mission in deep outer space (NOT a racetrack). A beautiful sleek Japanese-style pearl-ivory arrowhead racing spacecraft with bright vermilion-orange twin racing stripes, thin black panel lines, smoked dark canopy, claw shaped sweptback fins and glowing cyan dual engines is diving to the lower left, seen from a dramatically foreshortened high three-quarters front angle. It streaks towards a floating, very bright golden geometric octahedral energy crystal the size of its cockpit glowing with radiant yellow rays and tiny sparks. Surrounded by rugged, sharply faceted slate-blue asteroids with amber backlight, a second, smaller cyan blue and white racing craft in the distance, an enormous ringed icy turquoise planet on the horizon. Strong burst of light and great sense of speed. Black-blue space with sparse stars. Absolutely crucial asymmetric composition: ALL action on right side. The LEFT 40% of the image must be very DARK quiet empty indigo shadow with only a few little stars (we will overlay type here ourselves later). Put the white-orange foreground spaceship centered at x=73%, y=48%, the glowing gold crystal at x=54%, y=59% and the second small cyan craft at x=91%, y=35%. Keep these three important elements fully between y=26% and 74% for cropping to ultrawide banner. Asteroids extend out of the frame, glowing blue contrail streaks. Very polished vibrant illustrative painting. No border, no panels, no HUD, no typography, no words, no writing, no letters, no text, no watermarks, no emblems, no people.
