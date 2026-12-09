//
// Variables
//
let currentUrl = window.location.href
let iframeVisible = true
let menuDivHidden = true
let iframeHidden
let unhideIcon
let dragging
let toolbarIframe
let iframeDocument
let toolbarDiv
let menuDiv
let toolbarButtons
let menuButtonFlag
let hideMethodInUse
let isThrottled
let prevScrollPos
let currentPosition
let viewportUpdateFrame = null
let lastUsableViewportMetrics
let toolbarPresenceObserver
let bodyObserver
let initializationId = 0
let toolbarAllowed = false
let lifecycleListenersAdded = false
let toolbarColorSchemeQuery
let toolbarColorSchemeHandler
const settings = {}
const toolbarGeometry = globalThis.ToolbarGeometry
const isPrivate = browser.extension.inIncognitoContext
const buttonsToDisable = [
    'duplicateTabButton',
    'newTabButton',
    'settingsButton',
    'undoCloseTabButton',
    'closeAllTabsButton',
    'closeOtherTabsButton'
]

let findPanelHost
let findPanelInput
let findHighlightStyle
let findSearchTimer
let revealedFindMatch
let findViewportBeforeFocus
let findMatches = []
let activeFindMatch = -1
const findHighlightName = 'essential-toolbar-find'

function clearFindHighlights() {
    if (globalThis.CSS?.highlights) {
        CSS.highlights.delete(findHighlightName)
        CSS.highlights.delete(`${findHighlightName}-active`)
    }
    findMatches = []
    activeFindMatch = -1
    revealedFindMatch = undefined
}

function closeFindPanel() {
    if (!findPanelHost) return
    if (findSearchTimer !== undefined) clearTimeout(findSearchTimer)
    findSearchTimer = undefined
    findViewportBeforeFocus = undefined
    clearFindHighlights()
    findPanelHost?.remove()
    findPanelHost = null
    findPanelInput = null
    findHighlightStyle?.remove()
    findHighlightStyle = null
    scheduleToolbarGeometryUpdate()
}

function getFindMatchRect(range) {
    if (!range) return
    return Array.from(range.getClientRects()).find((rect) =>
        rect.width > 0 && rect.height > 0
    )
}

function positionFindPanel(matchRect = getFindMatchRect(revealedFindMatch)) {
    const { offsetTop, offsetLeft, width, height } = getViewportMetrics()
    const inset = 8
    const toolbar = toolbarIframe?.getBoundingClientRect()
    let top = offsetTop
    let bottom = offsetTop + height
    let left = offsetLeft
    let right = offsetLeft + width
    if (
        toolbar?.height > 0 && toolbar.width > 0 &&
        toolbar.top < bottom && toolbar.bottom > top &&
        toolbar.left < right && toolbar.right > left
    ) {
        if (currentPosition === 'top') top = Math.max(top, toolbar.bottom)
        if (currentPosition === 'bottom') bottom = Math.min(bottom, toolbar.top)
        if (currentPosition === 'left') left = Math.max(left, toolbar.right)
        if (currentPosition === 'right') right = Math.min(right, toolbar.left)
    }
    if (top >= bottom) {
        top = offsetTop
        bottom = offsetTop + height
    }
    if (right - left <= 2 * inset) {
        left = offsetLeft
        right = offsetLeft + width
    }

    setImportantStyle(findPanelHost, 'left', `${left + inset}px`)
    setImportantStyle(findPanelHost, 'width', `${Math.min(380, Math.max(0, right - left - 2 * inset))}px`)
    setImportantStyle(findPanelHost, 'max-height', `${Math.max(0, bottom - top - 2 * inset)}px`)
    const panelHeight = findPanelHost.getBoundingClientRect().height
    const page = document.scrollingElement
    const scrollRemaining = page
        ? Math.max(0, page.scrollHeight - page.clientHeight - window.scrollY)
        : 0
    const panelTop = bottom - panelHeight - inset
    // Move to the top only if the match cannot scroll above the bottom panel.
    if (
        matchRect &&
        panelTop >= top + matchRect.height + inset &&
        matchRect.bottom - scrollRemaining > panelTop
    ) {
        setImportantStyle(findPanelHost, 'top', `${top + inset}px`)
        top += panelHeight + inset
    } else {
        setImportantStyle(findPanelHost, 'top', `${panelTop}px`)
        bottom = panelTop
    }
    return { top, bottom, left, right }
}

function revealFindMatch(range) {
    revealedFindMatch = range
    const rect = getFindMatchRect(range)
    if (!rect) return
    const { top, bottom, left, right } = positionFindPanel(rect)
    if (top >= bottom) return

    const topGap = rect.top - top
    const bottomGap = bottom - rect.bottom
    const leftGap = rect.left - left
    const rightGap = right - rect.right
    const dy = topGap < 0 || bottomGap < 0 ? (topGap - bottomGap) / 2 : 0
    const dx = leftGap < 0 || rightGap < 0 ? (leftGap - rightGap) / 2 : 0
    if (dx || dy) window.scrollBy({ left: dx, top: dy, behavior: 'instant' })
}

function openFindPanel() {
    if (findPanelHost?.isConnected) {
        findPanelInput?.focus({ preventScroll: true })
        return
    }
    if (findPanelHost) closeFindPanel()
    findPanelHost = document.createElement('div')
    findPanelHost.id = 'essential-toolbar-find-panel'
    protectInjectedElement(findPanelHost, 'block')
    setImportantStyle(findPanelHost, 'top', '8px')
    const root = findPanelHost.attachShadow({ mode: 'closed' })
    findHighlightStyle = document.createElement('style')
    findHighlightStyle.textContent = `::highlight(${findHighlightName}){background:#ffdf00;color:#111}::highlight(${findHighlightName}-active){background:#ff7a00;color:#111}`
    ;(document.head || document.documentElement).appendChild(findHighlightStyle)
    // Layout adapted from the search and options panes in Brandon Richardson’s
    // {find+}: https://github.com/brandon1024/find/tree/288053b/popup (GPL-3.0).
    root.innerHTML = `
        <style>
            :host {
                color-scheme: light dark;
                font: 14px system-ui, sans-serif;
                color: CanvasText;
                overflow: auto;
                border-radius: 10px;
                box-shadow: 0 3px 18px #0006;
            }
            * { box-sizing: border-box }
            section {
                background: Canvas;
                border: 1px solid GrayText;
                border-radius: 10px;
                padding: 8px;
            }
            .row, .options {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 4px;
                margin-top: 4px;
            }
            .query {
                width: 100%;
                min-height: 44px;
                padding: 8px;
                color: FieldText;
                background: Field;
                border: 1px solid GrayText;
                border-radius: 6px;
                font: 16px system-ui, sans-serif;
            }
            button {
                min-width: 44px;
                min-height: 44px;
                padding: 4px 8px;
                border: 1px solid transparent;
                border-radius: 6px;
                color: ButtonText;
                background: ButtonFace;
                font: inherit;
            }
            button:disabled { opacity: .45 }
            button[aria-expanded=true] { border-color: Highlight }
            label { display: flex; align-items: center; min-height: 44px; padding-right: 6px }
            [hidden] { display: none }
            .count { flex: 1; min-width: 4em; font-size: 12px }
            .error { margin: 4px 0 0; overflow-wrap: anywhere }
        </style>
        <section role="search" aria-label="Find in page">
            <input class="query" type="text" placeholder="Find in page"
                aria-label="Find in page" autocomplete="off" spellcheck="false"
                autocapitalize="off" enterkeyhint="search">
            <div class="row">
                <span class="count" role="status"></span>
                <button type="button" data-prev aria-label="Previous match" disabled>↑</button>
                <button type="button" data-next aria-label="Next match" disabled>↓</button>
                <button type="button" data-options aria-expanded="false"
                    aria-controls="find-options">Options</button>
                <button type="button" data-close aria-label="Close find panel">×</button>
            </div>
            <div class="options" id="find-options" hidden>
                <label><input type="checkbox" data-regex>Regex</label>
                <label><input type="checkbox" data-case>Match case</label>
                <label><input type="checkbox" data-word>Whole word</label>
                <button type="button" data-clear>Clear</button>
            </div>
            <p class="error" role="alert" hidden></p>
        </section>
    `
    document.documentElement.appendChild(findPanelHost)
    const input = root.querySelector('.query')
    findPanelInput = input
    const count = root.querySelector('.count')
    const errorMessage = root.querySelector('.error')
    const previous = root.querySelector('[data-prev]')
    const next = root.querySelector('[data-next]')
    const options = root.querySelector('[data-options]')
    const optionsPanel = root.querySelector('.options')
    const toggles = Array.from(optionsPanel.querySelectorAll('input'))
    const [regexToggle, caseToggle, wordToggle] = toggles

    function paintActive() {
        const match = findMatches[activeFindMatch]
        if (globalThis.Highlight && globalThis.CSS?.highlights) {
            CSS.highlights.delete(`${findHighlightName}-active`)
            if (match) {
                const highlight = new Highlight(match)
                highlight.priority = 1
                CSS.highlights.set(`${findHighlightName}-active`, highlight)
            }
        }
        count.textContent = findMatches.length
            ? `${activeFindMatch + 1} of ${findMatches.length}`
            : input.value ? '0 matches' : ''
        previous.disabled = next.disabled = !findMatches.length
    }
    function runSearch() {
        clearFindHighlights()
        clearTimeout(findSearchTimer)
        findSearchTimer = undefined
        if (!findPanelHost?.isConnected) return
        errorMessage.hidden = true
        input.removeAttribute('aria-invalid')
        const query = input.value
        if (!query || !document.body) {
            paintActive()
            positionFindPanel()
            return
        }
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const parent = node.parentElement
                return parent && !parent.closest('script,style,noscript,textarea,input,select,option,[contenteditable=true],#essential-toolbar-find-panel') && node.nodeValue.trim()
                    ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
            }
        })
        const segments = []
        let text = ''
        while (walker.nextNode() && text.length < 250000) {
            const node = walker.currentNode
            const start = text.length
            text += node.nodeValue
            segments.push({ node, start, end: text.length })
            text += ' '
        }
        try {
            let source = query
            let flags = 'gu'
            if (regexToggle.checked && query.startsWith('/') && query.lastIndexOf('/') > 0) {
                const slash = query.lastIndexOf('/')
                source = query.slice(1, slash)
                flags = [...new Set((query.slice(slash + 1) + 'g' + (caseToggle.checked ? '' : 'i') + 'u'))].join('')
            } else if (regexToggle.checked) {
                flags += caseToggle.checked ? '' : 'i'
            } else {
                source = source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
                flags += caseToggle.checked ? '' : 'i'
            }
            if (wordToggle.checked) source = `\\b(?:${source})\\b`
            // Reject common nested-quantifier patterns that can stall a page's JavaScript thread.
            if (regexToggle.checked && /\([^)]*[+*][^)]*\)[+*{]/.test(source)) throw new Error('Nested quantifiers can make a page unresponsive')
            const regex = new RegExp(source, flags)
            let match
            while ((match = regex.exec(text)) && findMatches.length < 1000) {
                if (!match[0].length) { regex.lastIndex++; continue }
                const start = segments.find((item) => item.start <= match.index && item.end > match.index)
                const end = segments.find((item) => item.start < match.index + match[0].length && item.end >= match.index + match[0].length)
                if (start && end) {
                    const range = document.createRange()
                    range.setStart(start.node, match.index - start.start)
                    range.setEnd(end.node, match.index + match[0].length - end.start)
                    if (
                        getFindMatchRect(range) &&
                        getComputedStyle(start.node.parentElement).visibility === 'visible'
                    ) {
                        findMatches.push(range)
                    }
                }
            }
            if (globalThis.Highlight && globalThis.CSS?.highlights) {
                CSS.highlights.set(findHighlightName, new Highlight(...findMatches))
            }
            activeFindMatch = findMatches.length ? 0 : -1
            paintActive()
            positionFindPanel()
        } catch (error) {
            count.textContent = ''
            previous.disabled = next.disabled = true
            errorMessage.textContent = error.message
            errorMessage.hidden = false
            input.setAttribute('aria-invalid', 'true')
            positionFindPanel()
        }
    }

    function navigate(direction) {
        if (findSearchTimer !== undefined) runSearch()
        if (!findMatches.length) return
        if (revealedFindMatch || direction < 0) {
            activeFindMatch = (activeFindMatch + direction + findMatches.length) % findMatches.length
        }
        paintActive()
        revealFindMatch(findMatches[activeFindMatch])
    }

    input.addEventListener('focus', () => {
        findViewportBeforeFocus ??= getViewportMetrics()
    })
    input.addEventListener('input', () => {
        clearTimeout(findSearchTimer)
        findSearchTimer = setTimeout(runSearch, 120)
    })
    toggles.forEach((toggle) => toggle.addEventListener('change', runSearch))
    previous.addEventListener('click', () => navigate(-1))
    next.addEventListener('click', () => navigate(1))
    options.addEventListener('click', () => {
        optionsPanel.hidden = !optionsPanel.hidden
        options.setAttribute('aria-expanded', String(!optionsPanel.hidden))
        positionFindPanel()
    })
    root.querySelector('[data-clear]').addEventListener('click', () => {
        input.value = ''
        runSearch()
        input.focus({ preventScroll: true })
    })
    root.querySelector('[data-close]').addEventListener('click', closeFindPanel)
    root.addEventListener('keydown', (event) => {
        if (event.isComposing) return
        if (event.key === 'Escape') {
            event.preventDefault()
            closeFindPanel()
        } else if (event.key === 'Enter' && event.target === input) {
            event.preventDefault()
            navigate(event.shiftKey ? -1 : 1)
        }
    })
    positionFindPanel()
    input.focus({ preventScroll: true })
}

function getViewportMetrics() {
    const vv = window.visualViewport
    const width = vv?.width > 0 ? vv.width : window.innerWidth || document.documentElement.clientWidth
    const height = vv?.height > 0 ? vv.height : window.innerHeight || document.documentElement.clientHeight
    if (!(width > 0) || !(height > 0)) {
        return lastUsableViewportMetrics || {
            width: 360, height: 640, scale: 1, offsetLeft: 0, offsetTop: 0
        }
    }
    lastUsableViewportMetrics = {
        width,
        height,
        scale: vv?.scale > 0 ? vv.scale : 1,
        offsetLeft: vv?.offsetLeft || 0,
        offsetTop: vv?.offsetTop || 0
    }
    return lastUsableViewportMetrics
}

function setImportantStyle(element, property, value) {
    element.style.setProperty(property, value, 'important')
}

function protectInjectedElement(element, display) {
    const protectedStyles = {
        display,
        position: 'fixed',
        'z-index': '2147483647',
        margin: '0',
        padding: '0',
        'min-height': 'unset',
        'max-height': 'unset',
        'min-width': 'unset',
        'max-width': 'unset',
        border: '0',
        background: 'transparent',
        'border-radius': '0',
        transform: 'none',
        opacity: '1',
        visibility: 'visible',
        'pointer-events': 'auto',
        isolation: 'isolate'
    }

    Object.entries(protectedStyles).forEach(([property, value]) => {
        setImportantStyle(element, property, value)
    })
}

//
// Get settings
//
function getSettingsValues(requestId) {
    const keys = [
        'homepageURL',
        'newTabURL',
        'toolbarHeight',
        'toolbarWidth',
        'toolbarPositionPercent',
        'toolbarTransparency',
        'topBottomMargin',
        'defaultPosition',
        'theme',
        'iconTheme',
        'hideMethod',
        'pageUpDownScrollType',
        'pageUpDownScrollOverlap',
        'pageUpDownScrollOverlapLongpress',
        'excludedUrls',
        'checkboxStates',
        'buttonOrder',
        'buttonsInToolbarDiv'
    ]
    return browser.storage.sync.get(keys).then((result) => {
        if (requestId !== initializationId) return
        keys.forEach((key) => {
            settings[key] = result[key]
        })
        currentPosition = toolbarGeometry.normalizePosition(
            settings.defaultPosition
        )
    })
}

//
// Toolbar
//
function appendToolbar() {
    if (document.body) {
        appendToolbarSurface()
        return
    }
    bodyObserver = new MutationObserver(() => {
        if (document.body) {
            bodyObserver.disconnect()
            bodyObserver = null
            appendToolbarSurface()
        }
    })
    bodyObserver.observe(document.documentElement, { childList: true })
}

function appendToolbarSurface() {
    if (!toolbarAllowed) return
    if (iframeHidden) {
        unhideIcon = document.createElement('div')
        unhideIcon.setAttribute('id', 'essUnhideIcon')
        const img = document.createElement('img')
        img.src = browser.runtime.getURL(
            `icons/${settings.iconTheme}/unhide.svg`
        )
        img.style =
            'pointer-events: none; height: 50%; width: 50%; margin: auto'
        unhideIcon.style =
            'display: flex; position: fixed; z-index: 2147483647; margin: 0; padding: 0; border: 2px solid #38373f !important; background: rgba(43, 42, 51, 0.8) !important; color-scheme: light; border-radius: 20%; box-sizing: border-box'
        protectInjectedElement(unhideIcon, 'flex')
        setImportantStyle(unhideIcon, 'border', '2px solid #38373f')
        setImportantStyle(
            unhideIcon,
            'background',
            'rgba(43, 42, 51, 0.8)'
        )
        setImportantStyle(unhideIcon, 'border-radius', '20%')
        setImportantStyle(unhideIcon, 'box-sizing', 'border-box')
        unhideIcon.appendChild(img)
        document.body.insertAdjacentElement('beforeend', unhideIcon)
        makeDraggable(unhideIcon)
        updateToolbarGeometry()
    } else {
        toolbarIframe = document.createElement('iframe')
        toolbarIframe.style =
            'display: block !important; height: 0; position: fixed; z-index: 2147483647; margin: 0; padding: 0; min-height: unset; max-height: unset; min-width: unset; max-width: unset; border: 0; background: transparent; color-scheme: light; border-radius: 0'
        protectInjectedElement(toolbarIframe, 'block')
        toolbarIframe.src = browser.runtime.getURL('pages/toolbar.html')
        toolbarIframe.setAttribute('id', 'essBtnsToolbar')
        const iframe = toolbarIframe
        toolbarColorSchemeQuery = window.matchMedia('(prefers-color-scheme: dark)')
        toolbarColorSchemeHandler = () => applyColorSchemeToIframe(iframe)
        toolbarColorSchemeQuery.addEventListener('change', toolbarColorSchemeHandler)
        iframe.addEventListener('load', () => {
            if (iframe !== toolbarIframe || !iframe.isConnected) return
            iframeDocument =
                toolbarIframe.contentDocument ||
                toolbarIframe.contentWindow.document
            toolbarDiv = iframeDocument.getElementById('toolbar')
            menuDiv = iframeDocument.getElementById('menu')
            toolbarButtons = iframeDocument.querySelectorAll('.toolbar-button')
            applyColorSchemeToIframe(toolbarIframe)
            if (toolbarDiv && menuDiv) {
                styleToolbarDivs()
            }
            toggleButtonVisibility()
            appendButtons()
        })
        // Size before insertion; loading the iframe document may be delayed.
        updateToolbarGeometry()
        document.body.insertAdjacentElement('afterend', iframe)
    }
    hideOnScroll()
    addViewportListeners()
    observeToolbarPresence()
}

function applyColorSchemeToIframe(iframe) {
    if (settings.theme === 'light') {
        iframe.style.colorScheme = 'light'
    } else if (settings.theme === 'dark') {
        iframe.style.colorScheme = 'dark'
    } else {
        const prefersDarkScheme = window.matchMedia(
            '(prefers-color-scheme: dark)'
        ).matches
        iframe.style.colorScheme = prefersDarkScheme ? 'dark' : 'light'
    }
}

function styleToolbarDivs() {
    toolbarDiv.style.opacity = settings.toolbarTransparency
    const isHorizontal =
        toolbarGeometry.isHorizontalPosition(currentPosition)
    toolbarDiv.classList.toggle('horizontal', isHorizontal)
    menuDiv.classList.toggle('horizontal', isHorizontal)
    toolbarDiv.classList.toggle('vertical', !isHorizontal)
    menuDiv.classList.toggle('vertical', !isHorizontal)

    if (isHorizontal) {
        toolbarDiv.style.height = '100%'
        menuDiv.style.height = '50%'
        toolbarDiv.style.width = ''
        menuDiv.style.width = ''
        toolbarButtons.forEach((toolbarButton) => {
            toolbarButton.style.height = '100%'
            toolbarButton.style.width = ''
        })
    } else {
        toolbarDiv.style.width = '100%'
        menuDiv.style.width = '50%'
        toolbarDiv.style.height = ''
        menuDiv.style.height = ''
        toolbarButtons.forEach((toolbarButton) => {
            toolbarButton.style.width = '100%'
            toolbarButton.style.height = ''
        })
    }

    applyToolbarEdgeStyles()
    if (isPrivate) {
        toolbarDiv.style.backgroundColor = `rgba(var(--private-background), ${settings.toolbarTransparency})`
    }
}

function applyToolbarEdgeStyles() {
    const position = toolbarGeometry.normalizePosition(currentPosition)
    const requestedWidth = Number(settings.toolbarWidth)
    const isFullLength =
        !Number.isFinite(requestedWidth) || requestedWidth >= 100
    const borderWidths = {
        top: isFullLength ? '0 0 2px' : '0 2px 2px',
        bottom: isFullLength ? '2px 0 0' : '2px 2px 0',
        left: isFullLength ? '0 2px 0 0' : '2px 2px 2px 0',
        right: isFullLength ? '0 0 0 2px' : '2px 0 2px 2px'
    }

    const positionedElements = [toolbarDiv, menuDiv]
    positionedElements.forEach((element) => {
        element.style.top = 'unset'
        element.style.right = 'unset'
        element.style.bottom = 'unset'
        element.style.left = 'unset'
        element.style.borderWidth = borderWidths[position]
    })

    if (position === 'top') {
        toolbarDiv.style.top = '0'
        menuDiv.style.bottom = '0'
    } else if (position === 'bottom') {
        toolbarDiv.style.bottom = '0'
        menuDiv.style.top = '0'
    } else if (position === 'left') {
        toolbarDiv.style.left = '0'
        menuDiv.style.right = '0'
    } else {
        toolbarDiv.style.right = '0'
        menuDiv.style.left = '0'
    }

    updateMoveToolbarIcon()
}

function updateMoveToolbarIcon(button) {
    const moveToolbarButton =
        button ||
        iframeDocument?.querySelector('[data-button="moveToolbarButton"]')
    const chevronUp = moveToolbarButton?.querySelector(
        `svg.chevron-up.${settings.iconTheme}`
    )
    if (!chevronUp) return

    const rotations = {
        top: '180deg',
        bottom: '0deg',
        left: '90deg',
        right: '270deg'
    }
    chevronUp.style.transform = `rotate(${rotations[currentPosition]})`
}

function updateToolbarGeometry() {
    if (iframeHidden ? !unhideIcon : !toolbarIframe) return
    const metrics = getViewportMetrics()
    // Keep the bottom toolbar at its normal edge while the find keyboard covers it.
    const beforeFocus = findViewportBeforeFocus
    const findKeyboardOpen = currentPosition === 'bottom' &&
        beforeFocus?.scale === metrics.scale &&
        Math.abs(beforeFocus.width - metrics.width) < 2 &&
        (beforeFocus.height - metrics.height) * metrics.scale > 100
    const toolbarViewport = findKeyboardOpen
        ? { ...metrics, height: beforeFocus.height }
        : metrics
    const toolbarThickness = calculateToolbarThickness()
    const requestedGap = Number(settings.topBottomMargin)
    const edgeGap =
        Number.isFinite(requestedGap) && requestedGap > 0
            ? Math.floor(requestedGap / metrics.scale)
            : 0

    if (iframeHidden) {
        setImportantStyle(unhideIcon, 'height', `${toolbarThickness}px`)
        setImportantStyle(unhideIcon, 'width', `${toolbarThickness}px`)
        setImportantStyle(unhideIcon, 'left', `${
            Math.round(
                metrics.offsetLeft +
                    metrics.width -
                    toolbarThickness * 1.5
            )
        }px`)
        currentPosition === 'top'
            ? setImportantStyle(unhideIcon, 'top', `${
                  Math.round(metrics.offsetTop + toolbarThickness * 1.5)
              }px`)
            : setImportantStyle(unhideIcon, 'top', `${
                  Math.round(
                      metrics.offsetTop +
                          metrics.height -
                          toolbarThickness * 2.5
                  )
              }px`)
        return
    }

    const rect = toolbarGeometry.calculateRect({
        viewport: toolbarViewport,
        position: currentPosition,
        thickness: toolbarThickness,
        lengthPercent: settings.toolbarWidth,
        positionPercent: settings.toolbarPositionPercent,
        edgeGap
    })
    setImportantStyle(toolbarIframe, 'width', `${rect.width}px`)
    setImportantStyle(toolbarIframe, 'height', `${rect.height}px`)
    setImportantStyle(toolbarIframe, 'left', `${rect.left}px`)
    setImportantStyle(toolbarIframe, 'top', `${rect.top}px`)
    setImportantStyle(toolbarIframe, 'right', 'unset')
    setImportantStyle(toolbarIframe, 'bottom', 'unset')
    setImportantStyle(toolbarIframe, 'transform', 'none')
    setImportantStyle(toolbarIframe, 'margin', '0')
}

function calculateToolbarThickness() {
    const metrics = getViewportMetrics()
    const requestedHeight = Number(settings.toolbarHeight)
    const toolbarHeight =
        Number.isFinite(requestedHeight) && requestedHeight > 0
            ? requestedHeight
            : 42
    const menuMultiplier = iframeHidden || menuDivHidden ? 1 : 2
    return Math.max(
        1,
        Math.floor((toolbarHeight / metrics.scale) * menuMultiplier)
    )
}

function closeMenu() {
    if (!menuDivHidden) {
        menuDivHidden = true
        menuDiv.style.display = 'none'
        if (menuDiv.classList.contains('horizontal')) {
            toolbarDiv.style.height = '100%'
        } else {
            toolbarDiv.style.width = '100%'
        }
        updateToolbarGeometry()
        menuButtonFlag.classList.remove('pressed')
    }
}

function makeDraggable(element) {
    element.addEventListener('mousedown', handleDragStart)
    element.addEventListener('touchstart', handleDragStart)
    function handleDragStart() {
        unhideToolbar()
        document.body.style.overflow = 'hidden'
        document.body.style.touchAction = 'none'
        document.body.style.userSelect = 'none'
        const elWidth = element.getBoundingClientRect().width
        const elHeight = element.getBoundingClientRect().height
        const moveHandler = (event) => {
            //event.preventDefault()
            dragging = true
            const clientX = event.clientX || event.touches[0].clientX
            const clientY = event.clientY || event.touches[0].clientY
            const xPos = clientX - elWidth / 2
            const yPos = clientY - elHeight / 2
            element.style.left = `${xPos}px`
            element.style.top = `${yPos}px`
        }
        document.addEventListener('mousemove', moveHandler)
        document.addEventListener('touchmove', moveHandler)
        document.addEventListener('mouseup', handleDragEnd)
        document.addEventListener('touchend', handleDragEnd)
        function handleDragEnd() {
            dragging = false
            document.body.style.overflow = ''
            document.body.style.touchAction = ''
            document.body.style.userSelect = ''
            document.removeEventListener('mousemove', moveHandler)
            document.removeEventListener('touchmove', moveHandler)
        }
    }
}

function unhideToolbar() {
    setTimeout(function () {
        if (!dragging) {
            iframeHidden = false
            initializeToolbar()
        }
    }, 200)
}

//
// Buttons
//
// Feedback must never delay dispatching a toolbar action.
const buttonFeedbackTimers = new WeakMap()
function flashButton(button) {
    clearTimeout(buttonFeedbackTimers.get(button))
    button.classList.add('pressed')
    buttonFeedbackTimers.set(button, setTimeout(() => {
        button.classList.remove('pressed')
        buttonFeedbackTimers.delete(button)
    }, 100))
}

const buttonElements = {
    findInPageButton: {
        behavior: function () {
            flashButton(this)
            openFindPanel()
        }
    },
    homeButton: {
        behavior: function () {
            window.stop()
            flashButton(this)
            closeMenu()
            browser.runtime.sendMessage({
                action: 'updateTab',
                url: settings.homepageURL
            })
        }
    },
    duplicateTabButton: {
        behavior: function (e) {
            e.preventDefault()
            let updatedUrl = window.location.href
            flashButton(this)
            closeMenu()
            browser.runtime.sendMessage({
                action: 'duplicateTab',
                url: updatedUrl
            })
        }
    },
    menuButton: {
        behavior: function () {
            if (menuDivHidden) {
                this.classList.add('pressed')
                menuDivHidden = false
                if (menuDiv.classList.contains('horizontal')) {
                    toolbarDiv.style.height = '50%'
                } else {
                    toolbarDiv.style.width = '50%'
                }
                menuDiv.style.display = 'flex'
                menuButtonFlag = this
                updateToolbarGeometry()
            } else {
                closeMenu()
            }
        }
    },
    closeTabButton: {
        behavior: async function () {
            window.stop()
            flashButton(this)
            try {
                const response = await browser.runtime.sendMessage({
                    action: 'closeTab'
                })
                if (!response?.ok) {
                    console.error(
                        'Failed to close tab from toolbar',
                        response?.error || 'Unknown error'
                    )
                }
            } catch (error) {
                console.error('Failed to close tab from toolbar', error)
            }
        }
    },
    newTabButton: {
        behavior: function () {
            flashButton(this)
            closeMenu()
            browser.runtime.sendMessage({
                action: 'createTab',
                url: settings.newTabURL
            })
        }
    },
    hideButton: {
        behavior: function () {
            flashButton(this)
            closeMenu()
            iframeHidden = true
            initializeToolbar()
        }
    },
    moveToolbarButton: {
        behavior: function () {
            flashButton(this)
            closeMenu()
            currentPosition =
                toolbarGeometry.getOppositePosition(currentPosition)
            applyToolbarEdgeStyles()
            updateToolbarGeometry()
        }
    },
    // devToolsButton: {
    //     behavior: function () {
    //         this.classList.add('pressed')
    //         const bookmarkletCode = "(function () { var script = document.createElement('script'); script.src='https://cdn.jsdelivr.net/npm/eruda'; document.body.append(script); script.onload = function () { eruda.init(); } })();"
    //         const bookmarkletAnchor = document.createElement('a')
    //         bookmarkletAnchor.href = 'javascript:' + bookmarkletCode
    //         document.body.appendChild(bookmarkletAnchor)
    //         bookmarkletAnchor.click()
    //         document.body.removeChild(bookmarkletAnchor)
    //         setTimeout(() => {
    //             this.classList.remove('pressed')
    //             //closeMenu()
    //         }, 100)
    //     },
    // },
    goBackButton: {
        behavior: function () {
            window.stop()
            flashButton(this)
            closeMenu()
            browser.runtime.sendMessage({ action: 'goBack' })
        }
    },
    goForwardButton: {
        behavior: function () {
            window.stop()
            flashButton(this)
            closeMenu()
            browser.runtime.sendMessage({ action: 'goForward' })
        }
    },
    reloadButton: {
        behavior: function () {
            window.stop()
            flashButton(this)
            closeMenu()
            browser.runtime.sendMessage({ action: 'reload' })
        }
    },
    settingsButton: {
        behavior: function () {
            flashButton(this)
            closeMenu()
            browser.runtime.sendMessage({ action: 'openSettings' })
        }
    },
    undoCloseTabButton: {
        behavior: function () {
            flashButton(this)
            closeMenu()
            browser.runtime.sendMessage({ action: 'undoCloseTab' })
        }
    },
    scrollTopButton: {
        behavior: function () {
            flashButton(this)
            closeMenu()
            findScrollableElement().scrollTo({ top: 0, behavior: 'smooth' })
        }
    },
    scrollBottomButton: {
        behavior: function () {
            flashButton(this)
            closeMenu()
            const element = findScrollableElement()
            element.scrollTo({
                top: element.scrollHeight,
                behavior: 'smooth'
            })
        }
    },
    pageUpButton: {
        behavior: function () {
            flashButton(this)
            closeMenu()
            const element = findScrollableElement()
            const overlapSetting = settings.pageUpDownScrollOverlap || 80
            const offset = Math.max(window.innerHeight - overlapSetting, 10)
            const targetTop = Math.max(0, element.scrollTop - offset)
            element.scrollTo({
                top: targetTop,
                behavior: settings.pageUpDownScrollType
            })
        },
        longPressBehavior: function () {
            flashButton(this)
            closeMenu()
            const element = findScrollableElement()
            const overlapSetting =
                settings.pageUpDownScrollOverlapLongpress || 60
            const offset = Math.max(window.innerHeight - overlapSetting, 10)
            const targetTop = Math.max(0, element.scrollTop - offset)
            element.scrollTo({
                top: targetTop,
                behavior: settings.pageUpDownScrollType
            })
        }
    },
    pageDownButton: {
        behavior: function () {
            flashButton(this)
            closeMenu()
            const element = findScrollableElement()
            const overlapSetting = settings.pageUpDownScrollOverlap || 80
            const offset = Math.max(window.innerHeight - overlapSetting, 10)
            const targetTop = Math.min(
                element.scrollHeight,
                element.scrollTop + offset
            )
            element.scrollTo({
                top: targetTop,
                behavior: settings.pageUpDownScrollType
            })
        },
        longPressBehavior: function () {
            flashButton(this)
            closeMenu()
            const element = findScrollableElement()
            const overlapSetting =
                settings.pageUpDownScrollOverlapLongpress || 60
            const offset = Math.max(window.innerHeight - overlapSetting, 10)
            const targetTop = Math.min(
                element.scrollHeight,
                element.scrollTop + offset
            )
            element.scrollTo({
                top: targetTop,
                behavior: settings.pageUpDownScrollType
            })
        }
    },
    closeAllTabsButton: {
        behavior: function () {
            window.stop()
            flashButton(this)
            closeMenu()
            browser.runtime.sendMessage({
                action: 'closeAllTabs',
                url: settings.homepageURL
            })
        }
    },
    closeOtherTabsButton: {
        behavior: function () {
            flashButton(this)
            closeMenu()
            browser.runtime.sendMessage({ action: 'closeOtherTabs' })
        }
    },
    toggleDesktopSiteButton: {
        behavior: function () {
            window.stop()
            flashButton(this)
            closeMenu()
            browser.storage.local.get('isDesktopSite').then((result) => {
                if (!result.isDesktopSite) {
                    browser.storage.local
                        .set({ isDesktopSite: true })
                        .then(() => {
                            browser.runtime.sendMessage({
                                action: 'toggleDesktopSite'
                            })
                        })
                } else {
                    browser.storage.local
                        .set({ isDesktopSite: false })
                        .then(() => {
                            browser.runtime.sendMessage({
                                action: 'toggleDesktopSite'
                            })
                        })
                }
            })
        }
    },
    openWithButton: {
        behavior: function () {
            window.stop()
            flashButton(this)
            const currentUrl = window.location.href
            const scheme = currentUrl.split(':').shift()
            const shortUrl = currentUrl.split(':').pop()
            const intentUrl = `intent:${shortUrl}#Intent;action=android.intent.action.VIEW;scheme=${scheme};end`
            closeMenu()
            browser.runtime.sendMessage({
                action: 'updateTab',
                url: intentUrl
            })
        }
    },
    copyLinkButton: {
        behavior: function () {
            flashButton(this)
            const currentUrl = window.location.href
            navigator.clipboard
                .writeText(currentUrl)
                .then(() => {
                    //text copied notification
                })
                .catch((err) => {
                    //error notification. Create function notify(text) 3s.
                })
            closeMenu()
        }
    },
    addTopSiteButton: {
        behavior: function () {
            flashButton(this)
            triggerAddTopSitePrompt()
            closeMenu()
        }
    },
    shareButton: {
        behavior: function () {
            flashButton(this)
            closeMenu()
            navigator.share({
                title: document.title,
                url: window.location.href
            })
        }
    }
    // Add more buttons
}

function triggerAddTopSitePrompt() {
    ;(async () => {
        try {
            const { createPrompt } = await import(
                browser.runtime.getURL('scripts/topSitePrompt.js')
            )
            createPrompt()
        } catch (error) {
            console.error('Error importing or executing createPrompt:', error)
        }
    })()
}

function toggleButtonVisibility() {
    if (iframeHidden) return
    const fragment = document.createDocumentFragment()
    settings.buttonOrder.forEach((buttonId) => {
        const button = iframeDocument.querySelector(
            `[data-button="${buttonId}"]`
        )
        if (button && settings.checkboxStates[buttonId]) {
            if (isPrivate && buttonsToDisable.includes(buttonId)) return
            const svgs = button.querySelectorAll('svg')
            switch (buttonId) {
                case 'duplicateTabButton':
                    showSVG(svgs, settings.iconTheme)
                    button.href = currentUrl
                    button.addEventListener('touchstart', function () {
                        if (currentUrl !== window.location.href) {
                            currentUrl = window.location.href
                            button.href = currentUrl
                        }
                    })
                    break
                case 'moveToolbarButton':
                    showSVG(svgs, settings.iconTheme)
                    updateMoveToolbarIcon(button)
                    break
                case 'toggleDesktopSiteButton':
                    browser.storage.local
                        .get('isDesktopSite')
                        .then((result) => {
                            const isDesktopSite = result.isDesktopSite
                            const toggleClass = isDesktopSite
                                ? 'smartphone'
                                : 'toggleDesktopSiteButton'
                            showSVG(svgs, settings.iconTheme, toggleClass)
                        })
                    break
                default:
                    showSVG(svgs, settings.iconTheme)
                    break
            }
            button.style.display = 'flex'
            fragment.appendChild(button)
            if (buttonElements[buttonId] && buttonElements[buttonId].behavior) {
                button.removeEventListener(
                    'click',
                    buttonElements[buttonId].behavior
                )

                // Add longpress detection for Page Up/Down buttons
                if (
                    buttonId === 'pageUpButton' ||
                    buttonId === 'pageDownButton'
                ) {
                    let longPressTimer = null
                    let isLongPress = false

                    const startLongPress = () => {
                        longPressTimer = setTimeout(() => {
                            isLongPress = true
                            if (buttonElements[buttonId].longPressBehavior) {
                                buttonElements[buttonId].longPressBehavior.call(
                                    button
                                )
                            }
                        }, 500)
                    }

                    const cancelLongPress = () => {
                        if (longPressTimer) {
                            clearTimeout(longPressTimer)
                            longPressTimer = null
                        }
                        if (!isLongPress) {
                            buttonElements[buttonId].behavior.call(button)
                        }
                        isLongPress = false
                    }

                    // Remove existing longpress event listeners if they exist
                    button.removeEventListener(
                        'mousedown',
                        button._longPressStart
                    )
                    button.removeEventListener(
                        'touchstart',
                        button._longPressStart
                    )
                    button.removeEventListener('mouseup', button._longPressEnd)
                    button.removeEventListener('touchend', button._longPressEnd)

                    // Add longpress detection
                    button._longPressStart = (e) => {
                        if (e.type === 'touchstart') {
                            e.preventDefault()
                        }
                        isLongPress = false
                        startLongPress()
                    }

                    button._longPressEnd = () => {
                        cancelLongPress()
                    }

                    button.addEventListener('mousedown', button._longPressStart)
                    button.addEventListener(
                        'touchstart',
                        button._longPressStart
                    )
                    button.addEventListener('mouseup', button._longPressEnd)
                    button.addEventListener('touchend', button._longPressEnd)
                    //button.addEventListener('mouseleave', button._longPressEnd)
                } else {
                    button.addEventListener(
                        'click',
                        buttonElements[buttonId].behavior
                    )
                }
                buttonElements[buttonId].element = button
            }
        }
    })
    iframeDocument.body.appendChild(fragment)
}

function showSVG(svgs, theme, additionalClass) {
    svgs.forEach((svg) => {
        if (
            svg.classList.contains(theme) &&
            (!additionalClass || svg.classList.contains(additionalClass))
        ) {
            svg.style.display = 'flex'
        }
    })
}

function appendButtons() {
    if (iframeHidden) return
    let buttonsAppended = 0
    const toolbarFragment = document.createDocumentFragment()
    const menuFragment = document.createDocumentFragment()
    settings.buttonOrder.forEach((buttonId) => {
        const button = iframeDocument.querySelector(
            `[data-button="${buttonId}"]`
        )
        if (button && settings.checkboxStates[buttonId]) {
            if (isPrivate && buttonsToDisable.includes(buttonId)) {
                buttonsAppended++
                return
            }
            if (buttonsAppended < settings.buttonsInToolbarDiv) {
                toolbarFragment.appendChild(button)
            } else {
                menuFragment.appendChild(button)
            }
            buttonsAppended++
        }
    })
    toolbarDiv.appendChild(toolbarFragment)
    menuDiv.appendChild(menuFragment)
}

function findScrollableElement() {
    const candidates = document.querySelectorAll('main, div, section')
    const viewportWidth = document.documentElement.clientWidth
    const viewportHeight = document.documentElement.clientHeight
    if (document.documentElement.scrollHeight > viewportHeight) {
        return document.documentElement
    }
    if (document.body.scrollHeight > document.body.clientHeight) {
        return document.body
    }
    for (const el of candidates) {
        if (
            el.scrollHeight > viewportHeight * 0.95 &&
            el.clientWidth > viewportWidth * 0.8 &&
            (getComputedStyle(el).overflowY === 'auto' ||
                getComputedStyle(el).overflowY === 'scroll')
        ) {
            return el
        }
    }
    return document.documentElement
}

//
// Hide on scroll method
//
function handleScroll() {
    let currentScrollPos = window.scrollY
    if (findPanelHost?.isConnected) {
        prevScrollPos = currentScrollPos
        return
    }
    if (!isThrottled) {
        isThrottled = true
        setTimeout(function () {
            isThrottled = false
        }, 100)
        if (Math.abs(prevScrollPos - currentScrollPos) <= 5) {
            return
        }
        if (prevScrollPos > currentScrollPos && !iframeVisible) {
            setImportantStyle(toolbarIframe, 'display', 'block')
            iframeVisible = true
        } else if (prevScrollPos < currentScrollPos && iframeVisible) {
            setImportantStyle(toolbarIframe, 'display', 'none')
            iframeVisible = false
        }
    }
    prevScrollPos = currentScrollPos
}

function handleTouchStart(event) {
    prevTouchY = event.touches[0].clientY
}

function handleTouchMove(event) {
    let currentTouchY = event.touches[0].clientY
    if (findPanelHost?.isConnected) {
        prevTouchY = currentTouchY
        return
    }
    if (!isThrottled) {
        isThrottled = true
        setTimeout(function () {
            isThrottled = false
        }, 100)
        if (Math.abs(prevTouchY - currentTouchY) <= 5) {
            return
        }
        if (prevTouchY < currentTouchY && !iframeHidden && !iframeVisible) {
            setImportantStyle(toolbarIframe, 'display', 'block')
            iframeVisible = true
        } else if (prevTouchY > currentTouchY && iframeVisible) {
            setImportantStyle(toolbarIframe, 'display', 'none')
            iframeVisible = false
        }
    }
    prevTouchY = currentTouchY
}

function hideOnScroll() {
    if (hideMethodInUse === 'scroll') {
        window.removeEventListener('scroll', handleScroll)
    } else if (hideMethodInUse === 'touch') {
        window.removeEventListener('touchstart', handleTouchStart)
        window.removeEventListener('touchmove', handleTouchMove)
    }
    if (iframeHidden) return
    if (settings.hideMethod === 'scroll') {
        hideMethodInUse = 'scroll'
        isThrottled = false
        prevScrollPos = window.scrollY
        window.addEventListener('scroll', handleScroll)
    } else if (settings.hideMethod === 'touch') {
        hideMethodInUse = 'touch'
        isThrottled = false
        let prevTouchY
        window.addEventListener('touchstart', handleTouchStart)
        window.addEventListener('touchmove', handleTouchMove)
    }
}

//
// Initialize toolbar
//
function scheduleToolbarGeometryUpdate() {
    if (viewportUpdateFrame !== null) return
    viewportUpdateFrame = window.requestAnimationFrame(() => {
        viewportUpdateFrame = null
        updateToolbarGeometry()
        if (findPanelHost?.isConnected) positionFindPanel()
    })
}

function addViewportListeners() {
    window.addEventListener('resize', scheduleToolbarGeometryUpdate)
    window.visualViewport?.addEventListener(
        'resize',
        scheduleToolbarGeometryUpdate
    )
    window.visualViewport?.addEventListener(
        'scroll',
        scheduleToolbarGeometryUpdate
    )
}

function removeViewportListeners() {
    window.removeEventListener('resize', scheduleToolbarGeometryUpdate)
    window.visualViewport?.removeEventListener(
        'resize',
        scheduleToolbarGeometryUpdate
    )
    window.visualViewport?.removeEventListener(
        'scroll',
        scheduleToolbarGeometryUpdate
    )
    if (viewportUpdateFrame !== null) {
        window.cancelAnimationFrame(viewportUpdateFrame)
        viewportUpdateFrame = null
    }
}

function removeToolbar() {
    closeFindPanel()
    toolbarPresenceObserver?.disconnect()
    bodyObserver?.disconnect()
    bodyObserver = null
    if (toolbarColorSchemeQuery && toolbarColorSchemeHandler) {
        toolbarColorSchemeQuery.removeEventListener('change', toolbarColorSchemeHandler)
    }
    window.removeEventListener('scroll', handleScroll)
    window.removeEventListener('touchstart', handleTouchStart)
    window.removeEventListener('touchmove', handleTouchMove)
    hideMethodInUse = null
    const targetElement =
        document.getElementById('essUnhideIcon') ||
        document.getElementById('essBtnsToolbar')
    closeMenu()
    removeViewportListeners()
    window.removeEventListener('load', checkExistenceAndHeight)
    if (targetElement) targetElement.remove()
    toolbarIframe?.remove()
    unhideIcon?.remove()
    toolbarIframe = null
    unhideIcon = null
    iframeDocument = null
    toolbarDiv = null
    menuDiv = null
    toolbarButtons = null
}

function observeToolbarPresence() {
    if (!toolbarPresenceObserver) {
        toolbarPresenceObserver = new MutationObserver(recoverToolbar)
    }
    toolbarPresenceObserver.disconnect()
    toolbarPresenceObserver.observe(document.documentElement, { childList: true })
    if (iframeHidden && document.body) {
        toolbarPresenceObserver.observe(document.body, { childList: true })
    }
}

function recoverToolbar() {
    if (!toolbarAllowed || bodyObserver) return
    const surface = iframeHidden ? unhideIcon : toolbarIframe
    const parent = iframeHidden ? document.body : document.documentElement
    if (!surface?.isConnected || surface.parentElement !== parent) {
        removeToolbar()
        iframeVisible = true
        appendToolbar()
    } else {
        updateToolbarGeometry()
    }
}

function checkExistenceAndHeight() {
    recoverToolbar()
}

async function initializeToolbar() {
    if (!lifecycleListenersAdded) {
        lifecycleListenersAdded = true
        window.addEventListener('pageshow', recoverToolbar)
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) recoverToolbar()
        })
    }
    const requestId = ++initializationId
    toolbarAllowed = false
    removeToolbar()
    await getSettingsValues(requestId)
    if (requestId !== initializationId) return
    const problematicUrls = ['https://gaming.amazon.com']
    const isCurrentPageExcluded = [
        ...(settings.excludedUrls || []),
        ...problematicUrls
    ].some((excludedUrl) => {
        const pattern = new RegExp(
            '^' + excludedUrl.replace(/\*/g, '.*') + '$'
        )
        return pattern.test(currentUrl)
    })
    toolbarAllowed = !isCurrentPageExcluded
    if (toolbarAllowed) {
        iframeVisible = true
        appendToolbar()
        window.addEventListener('load', checkExistenceAndHeight, { once: true })
    }
}

browser.runtime.onMessage.addListener((message) => {
    if (message.action === 'reloadToolbar') {
        initializeToolbar()
    }
})

initializeToolbar()
