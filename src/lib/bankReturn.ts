// Enable Banking only sends the browser back to an https address, and it does
// not accept a custom scheme such as headroom://. The desktop app serves plain
// http on a loopback port that can change between launches, so it registers this
// static https page (relay/, deployed to GitHub Pages) instead. The page passes
// the bank's answer on to the desktop app through the headroom:// scheme, which
// reaches the app whatever its port is. Settings keeps the URL editable.
export const DESKTOP_RELAY_URL = 'https://mortennordbye.github.io/headroom/bank-return.html';
