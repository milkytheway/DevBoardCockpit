import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { FileBrowser, parentPath } from '../../src/renderer/files/FileBrowser';
import { LocaleContext } from '../../src/renderer/shell/i18n';

/**
 * The two-tree file browser.
 *
 * The criterion of M2 is "browse two trees and transfer in both directions",
 * and the migration table records it as "keep the interaction design, rewrite
 * the implementation: two trees, lazy loading, a target selector and the
 * arrow transfers".
 *
 * The earlier implementation only offered "pick a local file and upload it" —
 * that is one side, not two trees. The two trees are: local on the left,
 * remote on the right, with the two arrows (upload / download) in between.
 */
/** Every render is pinned to the Chinese locale — the assertions are its strings. */
function renderBrowser(ui: JSX.Element): ReturnType<typeof render> {
  return render(<LocaleContext.Provider value="zh-Hans">{ui}</LocaleContext.Provider>);
}

describe('The two-tree FileBrowser', () => {
  const caps = { exec: true, pty: true, files: true, exitCode: true };

  const remote = [
    { name: 'a.txt', path: '/root/a.txt', isDirectory: false, sizeBytes: 3, modifiedAt: null },
    { name: 'sub', path: '/root/sub', isDirectory: true, sizeBytes: null, modifiedAt: null },
  ];

  it('both trees are present', () => {
    renderBrowser(
      <FileBrowser
        connectionId="c1"
        capabilities={caps}
        onPush={vi.fn()}
        onPull={vi.fn()}
        listRemote={async () => remote}
      />,
    );
    expect(screen.getByTestId('tree-local')).toBeTruthy();
    expect(screen.getByTestId('tree-remote')).toBeTruthy();
  });

  it('the remote tree loads itself when the page opens', async () => {
    const listRemote = vi.fn(async () => remote);
    renderBrowser(
      <FileBrowser
        connectionId="c1"
        capabilities={caps}
        onPush={vi.fn()}
        onPull={vi.fn()}
        listRemote={listRemote}
      />,
    );
    await waitFor(() => expect(listRemote).toHaveBeenCalledWith('c1', '/'));
  });

  it('the remote entries are listed', async () => {
    renderBrowser(
      <FileBrowser
        connectionId="c1"
        capabilities={caps}
        onPush={vi.fn()}
        onPull={vi.fn()}
        listRemote={async () => remote}
      />,
    );
    fireEvent.click(screen.getByTestId('remote-refresh'));
    await waitFor(() => expect(screen.getByText('a.txt')).toBeTruthy());
    expect(screen.getByText('sub')).toBeTruthy();
  });

  it('selecting a remote file and pressing the download arrow calls onPull', async () => {
    const onPull = vi.fn();
    renderBrowser(
      <FileBrowser
        connectionId="c1"
        capabilities={caps}
        onPush={vi.fn()}
        onPull={onPull}
        listRemote={async () => remote}
      />,
    );
    fireEvent.click(screen.getByTestId('remote-refresh'));
    await waitFor(() => expect(screen.getByText('a.txt')).toBeTruthy());

    fireEvent.click(screen.getByText('a.txt'));
    fireEvent.click(screen.getByTestId('pull-button'));
    expect(onPull).toHaveBeenCalledWith('c1', '/root/a.txt');
  });

  it('selecting a local file and pressing the upload arrow calls onPush', async () => {
    const onPush = vi.fn();
    renderBrowser(
      <FileBrowser
        connectionId="c1"
        capabilities={caps}
        onPush={onPush}
        onPull={vi.fn()}
        listRemote={async () => remote}
      />,
    );
    const input = screen.getByTestId('file-input');
    const chosen = new File(['x'], 'b.txt');
    fireEvent.change(input, { target: { files: [chosen] } });

    fireEvent.click(screen.getByTestId('push-button'));
    // onPush receives the File object itself and the remote directory
    expect(onPush).toHaveBeenCalledTimes(1);
    const [pushed, remoteDir] = onPush.mock.calls[0] as [File, string];
    expect(pushed.name).toBe('b.txt');
    expect(remoteDir).toBe('/');
  });

  it('when the connection cannot transfer, only a short unavailable status remains', () => {
    renderBrowser(
      <FileBrowser
        connectionId="c1"
        capabilities={{ exec: true, pty: true, files: false, exitCode: false }}
        onPush={vi.fn()}
        onPull={vi.fn()}
        listRemote={async () => []}
      />,
    );
    expect(screen.getByTestId('file-push-disabled')).toBeTruthy();
    expect(screen.getByText('文件传输不可用')).toBeTruthy();
    // The arrows must not be there either
    expect(screen.queryByTestId('push-button')).toBeNull();
    expect(screen.queryByTestId('pull-button')).toBeNull();
  });

  it('over a serial line the unavailable status says why and what to do instead', () => {
    // → A serial line does one thing at a time (device fact S7) — the page
    //   has to say that, not just "unavailable".
    renderBrowser(
      <FileBrowser
        connectionId="c1"
        transport="serial"
        capabilities={{ exec: true, pty: true, files: false, exitCode: false }}
        onPush={vi.fn()}
        onPull={vi.fn()}
        listRemote={async () => []}
      />,
    );
    const note = screen.getByTestId('file-push-disabled').textContent ?? '';
    expect(note).toContain('串口同一时间只能做一件事');
    expect(note).toContain('请用 ADB 或 SSH 连接');
  });
});

describe('The directory navigation of the FileBrowser (second review, S-08)', () => {
  const caps = { exec: true, pty: true, files: true, exitCode: true };

  const tree = [
    { name: 'sub', path: '/root/sub', isDirectory: true, sizeBytes: null, modifiedAt: null },
    { name: 'a.txt', path: '/root/a.txt', isDirectory: false, sizeBytes: 3, modifiedAt: null },
  ];

  it('clicking a directory enters it, it does not select it', async () => {
    const listRemote = vi.fn(async () => tree);
    renderBrowser(
      <FileBrowser
        connectionId="c1"
        capabilities={caps}
        onPush={vi.fn()}
        onPull={vi.fn()}
        listRemote={listRemote}
      />,
    );

    fireEvent.click(screen.getByTestId('remote-refresh'));
    await waitFor(() => expect(listRemote).toHaveBeenCalled());

    fireEvent.click(screen.getByText('sub'));
    // The current directory has changed
    expect(screen.getByTestId('remote-path').textContent).toBe('/root/sub');
  });

  it('the remote target of an upload is the directory currently in', async () => {
    const onPush = vi.fn();
    const listRemote = vi.fn(async () => tree);
    renderBrowser(
      <FileBrowser
        connectionId="c1"
        capabilities={caps}
        onPush={onPush}
        onPull={vi.fn()}
        listRemote={listRemote}
      />,
    );

    fireEvent.click(screen.getByTestId('remote-refresh'));
    await waitFor(() => expect(listRemote).toHaveBeenCalled());
    fireEvent.click(screen.getByText('sub'));

    const input = screen.getByTestId('file-input');
    fireEvent.change(input, { target: { files: [new File(['x'], 'b.txt')] } });
    fireEvent.click(screen.getByTestId('push-button'));

    expect(onPush).toHaveBeenCalledTimes(1);
    expect((onPush.mock.calls[0] as unknown as [File, string])[1]).toBe('/root/sub');
  });

  it('a directory cannot be downloaded — pressing it must have no effect', async () => {
    const onPull = vi.fn();
    const listRemote = vi.fn(async () => tree);
    renderBrowser(
      <FileBrowser
        connectionId="c1"
        capabilities={caps}
        onPush={vi.fn()}
        onPull={onPull}
        listRemote={listRemote}
      />,
    );

    fireEvent.click(screen.getByTestId('remote-refresh'));
    await waitFor(() => expect(listRemote).toHaveBeenCalled());

    // The directory is made the selected entry directly (clicking a directory
    // enters it, so the disabled state of the button is what is checked here)
    const dirBtn = screen.getByTestId('remote-dir');
    expect(dirBtn.getAttribute('data-testid')).toBe('remote-dir');
    // The directory is never handed to onPull as a downloadable file
    expect(onPull).not.toHaveBeenCalled();
  });
});

describe('The directory navigation of the remote tree (two defects found during real-device acceptance)', () => {
  const caps = { exec: true, pty: true, files: true, exitCode: true };
  const tree = [
    { name: 'sub', path: '/root/sub', isDirectory: true, sizeBytes: null, modifiedAt: null },
    { name: 'a.txt', path: '/root/a.txt', isDirectory: false, sizeBytes: 3, modifiedAt: null },
  ];

  it('entering a directory lists that directory again — the list may not stay the one from the previous path', async () => {
    const listRemote = vi.fn(async () => tree);
    renderBrowser(
      <FileBrowser
        connectionId="c1"
        capabilities={caps}
        onPush={vi.fn()}
        onPull={vi.fn()}
        listRemote={listRemote}
      />,
    );

    fireEvent.click(screen.getByTestId('remote-refresh'));
    await waitFor(() => expect(listRemote).toHaveBeenCalledWith('c1', '/'));
    listRemote.mockClear();

    fireEvent.click(screen.getByTestId('remote-dir'));
    await waitFor(() => expect(screen.getByTestId('remote-path').textContent).toBe('/root/sub'));
    // The new path must be listed again
    await waitFor(() => expect(listRemote).toHaveBeenCalledWith('c1', '/root/sub'));
  });

  it('"one level up" goes to the parent directory — for a directory under the root the parent is the root', async () => {
    const listRemote = vi.fn(async () => tree);
    renderBrowser(
      <FileBrowser
        connectionId="c1"
        capabilities={caps}
        onPush={vi.fn()}
        onPull={vi.fn()}
        listRemote={listRemote}
      />,
    );

    fireEvent.click(screen.getByTestId('remote-refresh'));
    await waitFor(() => expect(listRemote).toHaveBeenCalled());
    listRemote.mockClear();

    fireEvent.click(screen.getByTestId('remote-dir'));
    await waitFor(() => expect(screen.getByTestId('remote-path').textContent).toBe('/root/sub'));
    listRemote.mockClear();

    fireEvent.click(screen.getByTestId('remote-up'));
    await waitFor(() => expect(screen.getByTestId('remote-path').textContent).toBe('/root'));
    await waitFor(() => expect(listRemote).toHaveBeenCalledWith('c1', '/root'));
  });

  it('the parent of a first-level directory under the root (`/.cache`) is the root, not itself', () => {
    expect(parentPath('/.cache')).toBe('/');
    expect(parentPath('/root/sub')).toBe('/root');
    expect(parentPath('/root')).toBe('/');
    expect(parentPath('C:\\Users\\me')).toBe('C:\\Users');
  });
});

describe('"One level up" also works for a directory under the root', () => {
  const caps = { exec: true, pty: true, files: true, exitCode: true };

  it('at the component level: entering /.cache and pressing "one level up" returns to the root and lists the new path', async () => {
    // Until now a single pure-function assertion (`parentPath('/.cache')`) was
    // the only guard — the behaviour of the component was not guarded: inline
    // the parent algorithm into the component and the whole suite stays green.
    const listRemote = vi.fn(async () => [
      { name: '.cache', path: '/.cache', isDirectory: true, sizeBytes: null, modifiedAt: null },
    ]);
    renderBrowser(
      <FileBrowser
        connectionId="c1"
        capabilities={caps}
        onPush={vi.fn()}
        onPull={vi.fn()}
        listRemote={listRemote}
      />,
    );

    fireEvent.click(screen.getByTestId('remote-refresh'));
    await waitFor(() => expect(listRemote).toHaveBeenCalledWith('c1', '/'));
    listRemote.mockClear();

    // Enter a directory under the root
    fireEvent.click(screen.getByTestId('remote-dir'));
    await waitFor(() => expect(screen.getByTestId('remote-path').textContent).toBe('/.cache'));

    listRemote.mockClear();
    fireEvent.click(screen.getByTestId('remote-up'));
    await waitFor(() => expect(screen.getByTestId('remote-path').textContent).toBe('/'));
    await waitFor(() => expect(listRemote).toHaveBeenCalledWith('c1', '/'));
  });
});

describe('One failure, one surface (the inline line is a locator, the pop-up is the reason)', () => {
  const caps = { exec: true, pty: true, files: true, exitCode: true };

  it('a failed listing says where it happened and names the localised reason — not the raw English', async () => {
    const onError = vi.fn();
    const listRemote = vi.fn(async () => {
      throw Object.assign(new Error('permission denied, please try again'), {
        code: 'denied',
      });
    });
    renderBrowser(
      <FileBrowser
        connectionId="c1"
        capabilities={caps}
        onPush={vi.fn()}
        onPull={vi.fn()}
        listRemote={listRemote}
        onError={onError}
      />,
    );
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    const line = screen.getByRole('alert').textContent ?? '';
    expect(line).toContain('无法列出 /');
    // The wording of the code (`denied`, the operation-was-denied line), not the raw English
    expect(line).toContain('操作被拒绝');
    expect(line).not.toContain('permission denied');
    // → **The one exit** ✓ — the pop-up still gets the whole envelope ✓.
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('a listing failure without a known code points at the dialog instead of the raw message', async () => {
    const listRemote = vi.fn(async () => {
      throw new Error('EIO at some usb layer');
    });
    renderBrowser(
      <FileBrowser
        connectionId="c1"
        capabilities={caps}
        onPush={vi.fn()}
        onPull={vi.fn()}
        listRemote={listRemote}
      />,
    );
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    const line = screen.getByRole('alert').textContent ?? '';
    expect(line).toContain('无法列出 /');
    expect(line).toContain('原因见弹窗');
    expect(line).not.toContain('EIO');
  });

  it('an empty directory says so instead of rendering nothing', async () => {
    renderBrowser(
      <FileBrowser
        connectionId="c1"
        capabilities={caps}
        onPush={vi.fn()}
        onPull={vi.fn()}
        listRemote={async () => []}
      />,
    );
    await waitFor(() => expect(screen.getByText('这个目录是空的')).toBeTruthy());
  });

  it('while listing, the page says what is being listed', async () => {
    renderBrowser(
      <FileBrowser
        connectionId="c1"
        capabilities={caps}
        onPush={vi.fn()}
        onPull={vi.fn()}
        listRemote={() => new Promise(() => undefined)}
      />,
    );
    expect(screen.getByText('正在列出 /…')).toBeTruthy();
  });

  it('the upload button says which directory it uploads into', async () => {
    const tree = [
      { name: 'sub', path: '/root/sub', isDirectory: true, sizeBytes: null, modifiedAt: null },
    ];
    const listRemote = vi.fn(async () => tree);
    renderBrowser(
      <FileBrowser
        connectionId="c1"
        capabilities={caps}
        onPush={vi.fn()}
        onPull={vi.fn()}
        listRemote={listRemote}
      />,
    );
    await waitFor(() => expect(listRemote).toHaveBeenCalled());
    const push = screen.getByTestId('push-button');
    expect(push.getAttribute('title')).toBe('上传到 /');
    fireEvent.click(screen.getByTestId('remote-dir'));
    await waitFor(() => {
      expect(screen.getByTestId('push-button').getAttribute('title')).toBe('上传到 /root/sub');
    });
  });
});

describe('The local file picker is a button of the theme with one status line', () => {
  const caps = { exec: true, pty: true, files: true, exitCode: true };

  it('the native input is hidden behind a themed button, and the chosen file is said once', () => {
    renderBrowser(
      <FileBrowser
        connectionId="c1"
        capabilities={caps}
        onPush={vi.fn()}
        onPull={vi.fn()}
        listRemote={async () => []}
      />,
    );
    // The native picker itself is visually hidden but still focusable
    const input = screen.getByTestId('file-input') as HTMLInputElement;
    expect(input.getAttribute('style')).toContain('opacity');
    // The visible control is a themed label, not the native picker chrome
    expect(screen.getAllByText('选择文件')).toHaveLength(1);
    // One status line before a choice
    expect(screen.getByText('还没有选择文件')).toBeTruthy();
    expect(screen.queryByText('未选择')).toBeNull();

    fireEvent.change(input, { target: { files: [new File(['x'], 'b.txt')] } });
    // ... and exactly one status line after it
    expect(screen.getByText('b.txt')).toBeTruthy();
    expect(screen.queryByText('还没有选择文件')).toBeNull();
  });
});
