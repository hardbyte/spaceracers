// A practice series can contain thousands of frames on a dense custom map.
// Keep the UI responsive and let navigation cancel pending work immediately.
const jobs = new Set()

export function stopSimulations() {
  for (const job of jobs) job.abort()
}

function simulate(task, input, signal, onProgress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
    const cancel = () => {
      worker.terminate()
      reject(signal.reason)
    }
    signal.addEventListener('abort', cancel, { once: true })
    function close() {
      signal.removeEventListener('abort', cancel)
      worker.terminate()
    }
    worker.onmessage = ({ data }) => {
      if (data.progress) {
        onProgress(data.progress)
        return
      }
      close()
      if (data.error) reject(new Error(data.error))
      else resolve(data.result)
    }
    worker.onerror = worker.onmessageerror = () => {
      close()
      reject(new Error('Could not run the simulator. Check that the WebAssembly build is available.'))
    }
    try {
      worker.postMessage({ task, input })
    } catch (error) {
      close()
      reject(error)
    }
  })
}

/** Read local inputs on the page. Only structured data goes to the worker. */
export async function runLab(event, prepare, show) {
  event.preventDefault()
  const form = event.currentTarget
  if (jobs.size) return
  const job = new AbortController()
  jobs.add(job)
  const button = form.querySelector('button')
  const buttons = form.parentElement.querySelectorAll('form button')
  const label = button.innerHTML
  form.querySelector('[role=alert]')?.remove()
  for (const b of buttons) b.disabled = true
  form.setAttribute('aria-busy', 'true')
  button.textContent = 'Simulating…'
  try {
    const { task, input, context } = await prepare(form.elements)
    if (job.signal.aborted || !form.isConnected) return
    const result = await simulate(task, input, job.signal, ({ done, total }) => {
      button.textContent = `Checked ${done} / ${total} rounds`
    })
    if (!job.signal.aborted && form.isConnected) show(result, context)
  } catch (error) {
    if (job.signal.aborted || !form.isConnected) return
    const notice = document.createElement('p')
    notice.setAttribute('role', 'alert')
    notice.textContent = error.message
    form.append(notice)
  } finally {
    jobs.delete(job)
    button.innerHTML = label
    form.removeAttribute('aria-busy')
    for (const b of buttons) b.disabled = false
  }
}
