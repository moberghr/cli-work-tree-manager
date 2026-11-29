import { describe, expect, it } from 'vitest';
import { networkMountRoots, onNetworkVolume, parseNetworkMounts } from '../../../src/core/platform/network-mounts.js';

/** Reported: macOS kept asking `"work" would like to access files on a network volume`. */
describe('network volumes are known, so nothing there is looked at', () => {
  it('reads macOS’s mount table: nfs, smb, afp, webdav and automounts, never a local disk', () => {
    const text = [
      '/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)',
      'map auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)',
      'OrbStack:/OrbStack on /Users/me/OrbStack (nfs, nodev, nosuid, noatime, mounted by me)',
      '//me@nas/share on /Volumes/share (smbfs, nodev, nosuid, mounted by me)',
      '/dev/disk5s1 on /Volumes/USB Stick (msdos, local, nodev, nosuid, noowners)',
    ].join('\n');
    expect(parseNetworkMounts(text, 'darwin')).toEqual(['/System/Volumes/Data/home', '/Users/me/OrbStack', '/Volumes/share']);
  });

  it('reads /proc/mounts on Linux, a space in a path written as \\040', () => {
    const text = [
      '/dev/sda1 / ext4 rw 0 0',
      'nas:/x /mnt/my\\040share nfs4 rw 0 0',
      '//nas/y /mnt/y cifs rw 0 0',
      'tmpfs /tmp tmpfs rw 0 0',
    ].join('\n');
    expect(parseNetworkMounts(text, 'linux')).toEqual(['/mnt/my share', '/mnt/y']);
  });

  it('a path is on one when it is the mount or inside it; macOS compares without case', () => {
    const roots = ['/home', '/Users/me/OrbStack'];
    expect(onNetworkVolume('/home/runner/work/warp/x.cs', roots, 'darwin')).toBe(true);
    expect(onNetworkVolume('/users/me/orbstack/a', roots, 'darwin')).toBe(true);
    expect(onNetworkVolume('/Users/me/OrbStackish/a', roots, 'darwin')).toBe(false);
    expect(onNetworkVolume('/homework/a', roots, 'darwin')).toBe(false);
    expect(onNetworkVolume('/Users/me/source/repos/warp', roots, 'darwin')).toBe(false);
    expect(onNetworkVolume('/users/me/orbstack/a', roots, 'linux')).toBe(false);
    expect(onNetworkVolume('C:\\Users\\Me\\Share\\a.txt', ['c:\\users\\me\\share'], 'win32')).toBe(true);
    expect(onNetworkVolume('C:\\Users\\Me\\Shared\\a.txt', ['C:\\Users\\Me\\Share'], 'win32')).toBe(false);
  });

  it('macOS’s automount points count before anything is mounted there; Windows has none here', () => {
    expect(networkMountRoots('darwin', 0)).toEqual(expect.arrayContaining(['/home', '/net', '/Network']));
    expect(networkMountRoots('win32', 10 * 60_000)).toEqual([]);
  });
});
