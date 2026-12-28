# The video on the website

- The page shows the video of the project under the first screen: a picture of our own (`site/video.webp`, a frame of the
  video) that a click replaces with the player, as the Live demo further down does. `playInPlace` in `site/main.js` does both.
- Nothing is asked of YouTube before the click; then `youtube-nocookie.com` is used. Without JavaScript the picture is a
  link to the video.
- The video itself and what makes it are not in the repository.
- Checked in headless Chrome at 1440 and 390 px: hosts asked before and after the click, the video plays in place, nothing
  sticks out sideways.
