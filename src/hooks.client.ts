/**
 * The web fonts come from another host, and nothing may wait for it. As an
 * import in app.css their stylesheet held back the first paint and every
 * script, for 30 seconds when that host was silent, with a whole Bible on
 * the device (issue #596). So app.html, which has the address, only asks for
 * the stylesheet early, as a preload, and it is put to use here once it has
 * arrived. Until then, and if it never does, the text is set in the fallback
 * faces app.css names.
 *
 * Not before it has arrived: a stylesheet still on its way holds back the
 * load event, and the service worker is registered on that.
 */
const fonts = document.querySelector<HTMLLinkElement>('#web-fonts');
if (fonts) {
    const use = () => { fonts.rel = 'stylesheet'; };
    // It may have been quicker than this script
    if (performance.getEntriesByName(fonts.href).length > 0) use();
    else fonts.addEventListener('load', use, { once: true });
}

export {};
