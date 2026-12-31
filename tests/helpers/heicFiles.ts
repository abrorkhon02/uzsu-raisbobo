import { gunzipSync } from 'node:zlib';
import { decodeJpeg } from './jpeg';

// HEIC photos for the tests, made on a Mac from a drawn picture of four fields: red and green above, blue and white
// below. No camera took them, and what they say about a phone and a place is invented.

const unpack = (packed: string): Buffer => gunzipSync(Buffer.from(packed, 'base64'));

/** 96 x 64 pixels in one piece. */
export const SMALL_HEIC = unpack(
  'H4sIAAAAAAAC/2NgYFBJK6ksyEjNTGYAgtzMNEPfzICi3MzENN9MDyeIOOOh3NSSRAYIUMxIySmCshkKMpNLGNCASkpmXhqQlkkpSk2DijECMU9pUY4ClM1XkFmSC5exyIToYGBgAmJRICeVCSqXUZ' +
  'ZsyIAkyAhS4lqRCVYulYmwgS85pTgZKMkINvFpZkFRAZA+klmQnA+khZPzc4ryknMqgCqYGNgaQM5JzsnJZDjN4ABki2QWF6RCDUoAYpAYZ2ZRPthvAgWZFZkgBjMHBwfIz0A3OTMyg4zfANYh94Hh' +
  'z98fPxgYuJkXAG0Xd2DkYfz/H6SAGaSCGYTkClQWAuWUnBgZ0SQWiCg4HuTvqJ6YGlygoJDAsQiojNOF8UBi0QmX4BSg8ZKZBbmJ8HBkZGtkYmZtawFydDJz8sGx5sIA9jg4wJiAHIZIcEACeYzfgL' +
  'QfiJ2bkgiLqe1AzAYJQ19fBi0gj4OBsT2TgQUaHVJgVcwLGEEuhAToAia4bMICZjjbAWpiqAbj+sXRbo01///eOv//29Pf+hc4Jlt2WndeKf//9ub/xx/+/18ncCsg/l+bTfuZW7Z/zS7bO7Blbv5/' +
  'r3byvzva93/POV5odzC5/UdO6Z0lp7Ye+mlYMMO7/AAA7IGSUp0CAAA=',
);

/** The same with an invented phone (`Invented Phone`), a program and a place in its Exif and XMP parts. */
export const PLACED_HEIC = unpack(
  'H4sIAAAAAAAC/11Sy08TQRif7QIWrICKGh8h64oJaui21ZhQaYNQjI/UFJWIF8Oyu7UT9zHZLnQJBzEiwXgQ/wGDjxsHSLgrJt446RFuJnhoTPSgERGs3+xOa9PJfvu9fvPN90IIdWSdCZLTsILgGD' +
  'gbTeOMbWA5m8aX+3x7YJehOTLyz/GcqttMRgQrDqo5HSo2s8CPqbaWZTYOKDRm6wKTmwl2jIpHxv4NhHigA6BoAebLjStRVGXkEPwGXOzBT1WMPE3d0JBMiI4V2cGWKdlq9oxr6BTYif+n0qyoeQWi' +
  'cH4insYzbQMTmwD/gIliAd+vWLptKroL+ABqmKJVKLqO0SrqBbkN54nGwo4AUVsjti2vJa0Eu9irKRgM0lZBKf0cT8MveTfav6Ptnc1NhHbz8/D6oV4uxJVKFMBTBE+/dtLxEnxiH8fVOObbhIvvW2' +
  'Ynn2s3iSCMBF8BrDHFrSirx/em5yD8YUwMudJ+ruFhgK+fmQYljnXLG3YKeYV7fa4bAD5Em0u1wAXgK940qPYH2FUqG6rMxh2g7WnwB5FOo9OgBRHPtXoRWoBiXNST9wD1zZ5EdWzWGXr7ijmumY6m' +
  'CpmcZWpVejQcAXedP2YUuO49herZZszA37PTZAFVtr9gZYbYG+2M06MCiUxvqbb3uHHXIHSxBdgSMx93E6KsWqNaHGRqlkTBgzj3E+JwOiP0W7YmnA9HwhEx2SQIQg8sWPxG6hK7DlpCzDkOiUtSoV' +
  'AIF86GLfueFO3u7pYiMSkW6wJEV37CdGS3y8yf8IOU46S0vGJjQhdXoLo8ao05CVFkGP+wPA1SecjMh72cw4plSK5MJGigVIlMgwM63m9rsmPZtyxLT1a3ukeq9ZZTkmpy8guWWMXJJrhZ7l6yCbo5' +
  '2Mktvh769fhHafvgnVJx69vfI0+kR1Zx/ePCz+nFYvT3zuDd0HDpy2K0+Kx1a01aQ/sWShuTn5Pa1wfr60ud14zlEndu8/bbT0ffhZbfzD2d+gdmcZ8imgQAAA==',
);

/** The same with ten bits a colour. */
export const TEN_BIT_HEIC = unpack(
  'H4sIAAAAAAAC/2NgYFBJK6ksyEjNrGAAgtzMNEPfzIAi30wPx9zMxDSIOOP23NSSRAYIUMxIySmCshkKMpNLGNCASkpmXhqQlkkpSk2DijECMU9pUY4ClM1XkFmSC5exyIToYGBgAmJRICeVCSqXUZ' +
  'ZsyIAkyAhS4lqRCVYulYmwgS85pTgZKMkINvFWZkFRAZDelVmQnA+khZPzc4ryknMqgLK8DGwNQCGRzOKCVKjmBCB2AGLOzKJ8sH8ECjIrMkEMZi4uLiBVBHSHMyMTyPkbwDrkPjD8+fvrFwMDN/MC' +
  'oJkSDow8jP//gxQwg1Qwg5CcOJPDQqCkshMjI5rMAhEFx4N8NxqrJ6YGFwhcSOBYBFTH6cJ4IGHOJkGRm0ALJDILchPhocfI2sjE0toMZOtk5uQngwRdGMC+BYcSky6QjgOHHpDH+BpIO4HYuSmJsO' +
  'gBOZsNEnC+vgxaQB4HA2N7JgMLNA6kIOG/gAkukrCAGc52gJoSpcG4fnF8+ZMf8W/n3P7/q/3v/88BqfLPmcv+Ov3/f2Xm/7/Hfdr/PxJ+8v7Sv/52t5913+X3t/H/Cmra8l9s/uI6kS/1PxU62m6b' +
  'rv0/M/3/s3Mbb4Tc82f8mCe88JXvBwAYTbmHiwIAAA==',
);

/** 1100 x 900 pixels in three by two tiles of 512, so that the last column and the last row are cut. */
export const TILED_HEIC = unpack(
  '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',
);

/** 8064 x 6048 pixels, 48 megapixels, in tiles as an iPhone writes them. */
export const HEIC_48_MP = unpack(
  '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' +
  'GTjWEAAA==',
);

/** The same, cropped to 8000 x 6000 by the file, so that it can only be decoded whole. */
export const CROPPED_HEIC_48_MP = unpack(
  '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' +
  'dkXS+LQEQgIhARyOcokH8CTSUum7ZhAAA=',
);

// The photos below are made with ffmpeg and put into their boxes by hand, each to reach one limit of the reader.

/** 1536 x 1536 pixels of black and white noise, one tile of 64 repeated: 2 MB are too few for it at the two best qualities. */
export const NOISY_HEIC = unpack(
  'H4sIAAAAAAAC/+1U5VsU2reeobtLOgSkQXKUbpBu6WaGjgEcUiSlkZCQRkBCOqRH0kEQpJGuEYShpOviOec+997fP3C/nPXutde7Yq/97PVhAwAAGkcozBPs' +
    'ALED3IsbxFHob4557eYAtQH8LSxge1fvfzjAE2IHBfyHEHlCoG5/MeC98kJcPf5qpwgAoP0VuVcs+ntLcO//7T0CAMgo77kEBOLu+NfJPxnKe8cB7Z8+Tt4Q' +
    'e8D/Cd5vYD87oT+0H+Lp7XlvSyCedh73FnqfUAACre9p8l/tGA8A1zfn5wAAMXrBfTcaWSAB8O7uTwH6nwr0P4sxPRO38D7JKQ8E/kemgDkMM8MI8hCx9fLl' +
    'n8D9RhBRdF+LrQiEezeyyt5fQQHx8XT4ZwKy/+j/imH9o4AHEE+3/x7l/TyA6AA0tLD7t2BkQrwd/n48ACPeHuLmBACiyd6X/It/8S/+xf8PAGRcbvY2UACQ' +
    'mvp/PjEy0kfAGvyVDkcFldRX5cb8I3d34wF7BN+q5mLFJPfDQvsC9ns8PK5NKvLerb+taOqe6FPzeTKUDYMnOJpj+LXOESfIHX16rw9MyaqRNYxTfaEQDyWD' +
    'eRo5bD8IyFm8kNTDDAyCs/P4sYfk9DOqjktFwTYHJQRZwy4TdEUeUOg6RlJv6qz7DJ0rlTSaBvJQgeH9W9Q28zkMhUJHzIGCBh24SyDKL1/5WRn9B7yjZFUL' +
    'NOZC50sUBtnLkkFOX7xxD5T5dVEoa3JD9uwUd1KyL0V8nDdGYIOFHf4RSeLQS8vXk62tW8tS/O05AyD70Uv+gjferRgchi50thqu/W4FkgFxBtufOyxHQcMh' +
    'kJPNhI1Jdz5ZoeVMu1XOHQAU9KFFgpO0nQqw0mrG8EIaQbPoW5zMIR6dsar0Q+AVjyluOVH297nezcqMuNLuxAFLzUpoFaaA9TBo2eJgdmuz5b3wsw2XxssQ' +
    'Mmuwo3zKLl19C+r3ge9ZaYs2J/FZSCpzVZBlXdrFF2mNfbZ5c3YvR6O62R0/H/aKtJz3NKVCn26C1TyapnnXjYAo+8T5t3zE1Q08AA5SzxHZerK+JR/G4mJr' +
    'Rbrqr7GvF8+y6cIhJB9vjqgJ07fSQ/G5KUtL8NMP0R/T5naNlMRp22GVk57GnXlTwVp+FhuwFXhI0plrX67c9p1LzUGm+Fdy7dSx+/Q6mzvFKzdwB2cETEYz' +
    't1jKMIkTMsttl0+aOmOF+2aVhg9k2G1GWK71ZZZHZ6Fm5XHHNNis01Kh6CEKgayRd/vlXFCDJplT9L3aU9+xgqC86L5tuMr16y8VtScQh7RPFaCIznHR3Fnm' +
    'mA3ehfggmbPCK4jikiv/SV5oSPrVWVWNXtmifr17cfrj0w6mH35YV+rdoYkGaU3UHc0zkg1nzxLDlM66orl+rY+rST3Z6X6pbJUoYdobsRA+CNnFwjj1/b6P' +
    '1/Gzof0KHh/VKrXDsIC2n5/jF8F5my7Gk+thwbgl+X2acy+j4M31nAW0DogaOTJyDB6UHvLBfdxzSVjCvdivX4PEIku++Hoqp1j/fBKwtFROib2DeymR5xzm' +
    'FcaI0tF5WmiVVRY2kwb8IGDS0nqoa5b+JRjG8cmBPl69a6ewPPTYm15y6o6Xw5Imsl+SaFCVGqKMoycRbSxXlBrIW3nx3r15k/lFTkM/+Mj18LJ+ppxq2U42' +
    'qHijbMqTc+hWWcimLuLUkKTAOn35/DUI8CAy5xvNd0ovFn8q36QQfbtgQVojn/2snAKDVJaSkTAc//zM7qBPdq1KEWfuCzTJYobMyCU8i4jC+VEp0enDaj6o' +
    'r8cBWOT5jCvrJ0GI7K2zHjqUUaRfxYs/ujyb447iVECVlBgXmJgr/KFXuOYdXNGM2SFuviWKQAIS62dVFPCmuyWiivOOMKoNFDQkIjr9w+gxGjTUtDg9x7CA' +
    'bQIhQP0gzrzbuBDjI1bk+BEMp/a8XD0sYZrbY3ysAa7tGcdqY/jSpMkmxrB4vU1ruTEISzqjAcFGhDTcCV2voH/dWmeyOY/F8f4hHq3MQJ12+GVWDKGyfO2O' +
    'Wb02AbpCY0BePlZCj5ErmNexvVP8O22mgu5eeOvHAj1/fNPEUWDTZOQTMWLrumb81vGA4gBEnEuPYGXG7N0v9NIbvVma7EJnrqaylxV45ykEIRfDQ4bJtth6' +
    '4JKAYuhQMSI9q/nnLWFDJzRjNb7nYKiX30h1pHRGo0ZGhVe9ZT4xX6IiOV5sS5tFinv/oomf8DKufySeaffq+kOBc8WaaPbEnG7CntA7vmWqcP7zowxLqUlT' +
    '3CzhQOIfY/MP8Cf3S1ewVExAiIlP21TGxVk8sxuy1zBJC5GKzCi8GdpqSWmRIisCvYNi8EuM/CEmfSG0fAufIaxnnnswnyk8/O6aM/oyZnti5kXJxYlmxdVc' +
    'NUfiNMMk8WqdDPnPzaq5p80/HZmevmdolyvaNuXSJKcP3Gvw2ECWnW5m6dFNt6lUiuzrMPQkrl0/qtwserRR6veEU8pWr4R6bjzx4bPnaeVzYxNUWQjv/l8w' +
    'kouapuyDxAHbnjn6BgjbtOn6cqOxw+8jg9++8mfYkx9So9b7HZ0v6A7VuRBj8gk9DM0cvRiaSBcBkBCmjpqlJ1uoD1ZJK9Bc2Fz2/FZyPefzSiYQR5WS77Th' +
    'MQvpFG8lOJ7cnVWJB/wOoRN42zCoVzQWf52p59ptXUfCqP6DwwBnjSATVIt9jsjw5h73qlKNU7iCdFeFXNYtBbixvQ2MwExRsEKKP145nOJEAUd+KihyPW/E' +
    'Zt4ibhS50B7QKJEYiiDRSJWYD65DxzvZ/GDJcOsyUS3AWPUl1gSufkl9GgWeQmsrBccDo2ICFYKToc23GLFEUvIKCFWukDz37SzQrdQu08xRDeknGzrehhMc' +
    'sUCfWfXLONVzxPmABfXwmCDVrKF7R1smcVOvUkpW9l01ZW2/5FOlrICyPOcKequF9LyjCj6VNBn3DMu4WGclnslA5savX989s3XaUlmN5HAbB9mB7MuHRa/y' +
    'qN427nE3tK9r4LWGGqGYEc4e5IiUl7TaprPUjAfyD1XEzHzZdzvVZcVHSE6YKey122VU8iZjJWXE0hO2dILXQkWe7gtioTx/3DGiIRuIpoOvdzZ4TsLJS0hs' +
    'Ku0jc1S5YUuQilb3mrdfMcC7Tx2mzVqFa5MO0+keRksOY7xVOyREwa3kZh7HULg8ugbwxEHj9zqxvDeOUbCgQj3UTur0Z/0BS4v44Fg53jJa0CA9FmRxyhcF' +
    'xiR8B9iHZuJRyIcE3toLHN+he1a2bZ9uKFjwsXxqcKBbMtjJ8hdnf+iAwOmLzvvAE8ESHeDifkMvaDfxSxp1RG78QCMx7DEpZZmmkB3kDL4AZCAB1oZz2eer' +
    'TLYevelKqoJvMyTlGnMaWltd4c//NG3R7/UxtSRuks00i4F+xH4TLBYQvqbahFxGisnXXcG1gNs4XeMnDBXEOeu1yTYxdW2SeIMd7egYHB4P/c1eZJuQOCGt' +
    '13QOvG/J8kee09ClnNxkfTtd3/WbOuauJqhgq6N0X2g+clAamMc/8H59QhQ4MB/pPbAaZ5vmn1e7W+a0M4X7nqeD66ZITFEiNuZGdLWDZo4OyYNf3L7L9O6u' +
    '9myrVo+3LSf2xdduNX7Z44zVPaLzXT6KN6RBv/DQYyDd5NLLmjQJBpLLe9ep2svj0bpqNI9ch1499VzlhBcQMJu0j/c/o7Bt2GSdRqwu2/MvhArsqxCwSeGo' +
    'BGSYLwZ1tGd43ExYnrqPNI0t8qgHJ+lOoewRGRXV8pVKWd5vhHKKDV54i39TgY/xvSTytLV4ZesTkHqh0sdIZmeZjokniIsixkK5gPQUhlhyyEJnNUVF4NtV' +
    'EYJiyX6+4ERHcu05ZKBD0lsi5NKTc4uFy4enWfEz6UhEEm1dh6DCyov+uJ0ND86dn+122HAL4WO+7KvPO2tejpSPUxUWovyKvtoQvD/k3WOLwpPhzEKj7c8Z' +
    'w+QKe9v+KEKkijGGSnqgHRX9zL2Td4756qq6aD+wVJ6nrdJTlE1NqyayVTgX04YsXCJVRoK3Mll8edqjxFvTzYULsPS7S67uIZuDn3yRi3riNUXNKCUN3ez8' +
    '7hF2rMpDUFP9JhMa5wbm6/FC2ITABnfmvJbUo9c/TJWc2JOydki5RsRvxizWB/KpNLaCHOm+dQcQ/3jgXcZ+zoFGmdjckN1G/oo/cAFnVbwZtqGlZ24CWxFE' +
    'pPU0ZA8/ENC09aKpZVoz+U7g75n0SWBencOh4ObLIkH3Uw76CNCWgJJiHF31hyFrPq0+Cy0Wh7tz3ERORzsVX3e4arXyZ5j2Hl8ZvRPY7MJPo+RsT4Rgx+Lz' +
    'rFyAcqVi4QQGSPVJqAmDHR8zbWRZA0nEL5YHzbBBrJOJj8oXditGa84yGYpgzJn1JD1k8YcNKvV47UFPzR5vubwnT4ddoxMG9mHyBHebHyfIWZ2f3xhjeVj4' +
    'R362pkSa4A/OH8rnelmawZxA7/RwbikcTWRdya/koW3AJmtDmFPo+LMB1C8lnwX/u3PdtyZTodlBt9JC8XsQGDen8c3uguwZ4LalF6Sa8d10+uT7QDKWEsiS' +
    'hh0v376/h/HgS72175vqUvSoKJQR7G2lm9QkGa1biY/VlDvEvEBK/exrtM5H3aV3Ux7Ez74gpqPftGFK8VON5NKJh9PglLkEkEOfU+jl/jqfQ068M8Yx1V8J' +
    'gBbGNGBq1r7xW8xbgizqHiyupWVzYw+zcBMOGIsUxB9lbJhdlH1S1mDSR458MnLHnGhCzh9XYufNjMjFxDlWiDekLmRcek8nUMTpQpC4PgF6tO3ceBTPD+QQ' +
    'MYK5nAXbrSIuYVwDKkRDHx5dvIPUNOpJ5hfZlcArWWO7wkmBna3UD38TEPAcm++u56zp4whwYyxOL/7wZyteAlYKSUhpEYns2JsdayShjC4KU4OAbBlhxCkY' +
    'Ukb7tw0CL0Ldb7pupuvLKsRLcMcWj6x/QGeTV33qg38XwC9MvSSEP1diUwh4ibKUugxc+t8siVYLxdfdptEsarxUmHhQ9n5E1Mg0wiEYUR485aqq/cwtEZA8' +
    'pGH7TftIhcHJqoShvDebhEW69wmhvbPdxY2dIt1TVcipjm9PbU//sxS01r0wXL8FnfB1oqn0YKuJtGRqmeAsgkMfPQ4y7h/A3aWrQjhxWcgaE6eVrheWnKyR' +
    'oDNlE2TNymXhoby+tQ+khkPuF45Q3GRlB1U8/9qVoORdXln8Mcb3bmmvtgn8mVJR9tmUo/IcfFPk08IhNT65qIK4n1A1bfWd3Qv62vOffUAcU7w7VoUjf+6x' +
    'wNykoT5o2pv2Qbc64YuEC6mN7Z8fDgmbQJkOvMTdKzS1rRFrYtZoVAleUwQCVjKrbomXtO0nKxAslZ9PTPtSwkw81AVus+zeVNYtEEaR+6MBcpdIVrS0ogiD' +
    'o4cb5lH5AdY6dibC6PNnRqNUOrUETi86LC94O7+4O5wKhNSdKnt52ObOsvanmgs7APB9tprkb5DyTwrhxYOrtuBijSAzl1EvUp4UTL5xIrvpqFI3w4XtqIwf' +
    'mr4Troq//NVi4RRpNDG9xKaJW5pLXNbMUg9gLJj6/madbZHnftxOBnnKtqAugPJo0efWHP6XfY1Op792TaumTHb1xPxtrG8yClmTugt0enuUUXuLnF+py1ta' +
    'UmZZCZ1rstoI0+rzuEbO00asmE3Gxn8uvUri05IJ4tQ1v2N+PXf8TYe0/JV1lHg9zRYCwZ+oVsHInBuxy4tFfUHgyn5tGhCtSuyEncOHkbNJu4bgEc3j09Si' +
    'lbJ+QT01umqJkznxYhGODAc3z+g387GKpGGnIN8EvjzHhw/PTUuCFDg6sUgcq14zvhJeL1Y2riUyq0Isr474hPgeHTZp08EvuUdnznHIDvyGkhyFHru6Oe/o' +
    'mnxE1QDegem5s73nxmj7RtxcevnUYKureS5H1KdnB/kfWXCSaIYlqUoPJ1jKVBS4s03mCBnpawhyVRZ27LtEPW7l1AyxNz72aYTItSWCtcU11uwYTAmFRDDJ' +
    'S2Xo3ACAtJnORhEUxWAhhFXootmE+9Cy9uz9dwS+MDGEIRxh8rKmpdCTocVLlCw9/n1TR2dHbfRxDZPn4sCKiBS2kyQ+LlH/QMKexRGpz4dGfdmdb/7cvlpe' +
    'n0ctf3P3NKQmyy51rWkz9fhNZWXY+OUp3bmGTDk9+vyOwgqKSUm1Y+4srcWZTdWItsrmoKbaRFj7UEV7P9dHN6nm6RnLYjxriQdzWBC/L/NA18ltwr63YdUj' +
    '7Hn66jnBafZW2UnY5rN6SEz5r7vz6IFN/iHFTEltyJIoknU3tLMigk6cCankgerK/IL9wr+aTcB1EiMKYl9ByZk9rsH2hfVcY+gILIwyCag0PqC54md4Rl5M' +
    'fkkrzYpxkbySP/ZAh1BcG5H9Sb3ho69WNKFFb14+aeXr48xw+QNz3h4BmfgE98ewjRCIg8PTjPYpv/E8SALq1AVZwPLiBFLQwCSQfWx4w7vG1b44SysA812L' +
    'NFJZIpwp6WqLmCbzG61XYLJ+XrNnUq708sDDFASOXxmse4/B7fWWpIzSQyPvfbl0D/gnDB3eTeyItyW+7QiioTpyHYMgNBUA/lV9VMqFSVEs4gd9bHP7STbX' +
    'sMerpuYRnKnjUbZjQ7u/yZOr5q5L5IBiGvHDzUOUdNZe1WYiZIgi2+QnGWF4Hv8F0iXjBD0YAAA=',
);

/** Four by four red tiles of 2048 x 1364: a row of them takes 33,521,664 bytes, the last size under 32 MB. Decoded whole it takes more memory than allowed. */
export const ROW_WITHIN_LIMIT_HEIC = unpack(
  'H4sIAAAAAAACE52TwWsTQRyF3+xskt3NZpNAgxFRYrEiWA9VkB5EWi2i4KFIQQULKdmkGeimSxoLEZSIUC8eCqIIlVJ7EEWwaj15qv+AeCu99ebVmxWr0d8mKiPTKbgMj3nfN2Qns7sA8pVGM6yWRQkAAlEZ' +
    '6Mz516DcmEDnOlj1p+rdOUJRauCfywtFI4hmDMAPMTUd/dwIkI0IA8y9AFwY3dYHcA9caqbUYlKLSy0hNUtqttQcqSWl5kotJTVPammpZaSWlRrYjBC1SnQWZHKiVikb3ZOZrAsfEjSA6mxpQIZcBU0VjKlg' +
    'XAUTKmipoK2CjgomVdBVwZQKeiqYVsGMCmb/QJYTYT0E8FyEpWkAzeps6SzjhF5FT+LdZ2y3t7aANF8Cw54h5rJ227TorBejxMMHj+wnYOg/w5gs5lEw8eL0tTerFw5fbr01iUbhF5bBYI2w9/U599whAD1i' +
    'Jix3Pgl6KWNjMivQHxgF4Isw+P1xZcEYh2HcNsApTIoYRZwiQWFR2BQORZLCpUhReBRpigxFlgIYFPVypXuPfl8Ek2DIwIg2H0McCViw4SAJFynQO56hM+W9gT/RAOP87365c4StmB9fv5zLF29+Wmyuj1+P' +
    'Ruv7+K2Fb32nhseGj27468bjExe/hNGhqcbVoeU7+Uu52uaOK9jK/QOrrR01OG6s3dXpX3fZaO2yoLCkX2Cc1Hr3vFYfL2h1cU2rP2g3zxZ01niqs+a2zibu6axzRWe9ZzrbM6+z+7S2t6izxzZ1dnCXp/yf' +
    'Y//oTwNdm4szBwAA',
);

/** The same with tiles two lines higher, the next size there is: a row takes 33,570,816 bytes. */
export const ROW_OVER_LIMIT_HEIC = unpack(
  'H4sIAAAAAAACE52TT2gTQRyF3+xsks1ms9lAgxVRYmlBsB6qID2ItFrEgwcRkXqopGSTZqCbLmksRFAiQr14CIiiVErtQRTBKt481aug9FZ6682reLFiNfrbRGVkOgWX4THv+4b9M7sLoLdcb4SVkigCQCDK' +
    'Q505/xqU6pPoHAcr/nStO0coinX8c7ihqAfRjAH4IaZnotONAdmIMMDcC8CB0W0DAHfBpWZKLSa1uNQSUrOklpSaLbWU1ByppaXmSi0jNU9qWamBzQpRLUd7QSYnquWS0d2ZqZrwIUEDqMwVh2TIVdBUwZgK' +
    'xlUwoYKWCiZV0FbBlAo6KphWQVcFMyroqWD2D2Q5EdZCAM9EWJwB0KjMFU8zTuhl9CbefMJ2e2sLyPAlMOwZYQ5rt02L9noxSty/9yD5GAyDpxiTRQt5E89Pfn73vv/hFWPNI0rBWs1lMFhj7G1t3jnTD6BH' +
    'zIalzi9BH2Xskszy9ADjAHwRBr9/riwY4zCMmwY4hUkRo4hTJCgsiiSFTZGicCjSFC5FhsKjyFIAw6JWKnevMeiLYAoMHgxwmIghjgQsJGEjBQdp0Dfu0Z7yvsCfrINx/vd+uX2IrZhrr17M9xauf1xsrE9c' +
    'jUbz+8SNhW8DJ0Yvjh7e8NeNR8fOfQmjTVONyyPLt3ov5KqbO65gK3cPvG7uqMFxbfW2Tv+6ykZzlwX5Jf0C47jWO2e1+mheqwurWv1Be/NsQWeNJzprbuts4o7O2uM66z7V2Z6Wzu7T2r6Czh7Z1NnhXd7y' +
    'f479538CIymc2TMHAAA=',
);

/** A picture of 64 x 64 cut out of one grey tile of 8192 x 6096, 49,938,432 pixels. */
export const TILE_WITHIN_LIMIT_HEIC = unpack(
  'H4sIAAAAAAACE+3WTWgTQRQH8P/MxmaLUS9qY08VBRdpxRyE4kEXG68eFIoKVut+NCPZZFyXQEUkoqCeRfGgGKvUg6KCn4iBCIIiHgQRUXtQLyLmEGgrAQuR3aRCPAo+McywH7Nv2Pdj3s4uCyDpBuMy4wgL' +
    'ADzhppp9VvScYBTNtjJjZ/1WH1JYAX5ri6UIvKjHAPSLbD5KlwZ4FGEAKwFIgLeubgDGHgCDQuTc6M5wZJnIuQ5v5RnzhY22IAcyBSsVdp8J6UsAk0JaeQCFTMEaYloYuh2le1TD3Fy9DizRSmDoMVmCNRox' +
    'HdBw6Xl4RPns+e7LYFi7hbH2gQqDjr1bzw2L1S9qyyvFMFoEEicmwBBPsyf+3f0mgKXikHSaJegD0POqPQazta8Q0psvJgdjGjg/Fk6pV/iOO19EW3hjYGDhPI2Dnj0aRMX7lcbYZbCb3aV9mwd+PMi9uzNS' +
    'Pjz77e2tkfLuewfeXB++uDH4+vratj87Tc6+l49r+rguP0ST/fsb3z5xOlWdvk+jAWs+ntmQpcI08N6TdBg0bR2lhodFQm7hKUJsR4UQaxCux+90VtcROmvRTjoruZ7OGuijs4ZMOitPaF0h/Ep9orPYKjrq' +
    'OB31hYziR+moz3S/AJvoKLJZxch+2WJTVNICm0yqUkld/WTSBTJphkqKk63yeJpMukomPSWTXpJJ1Q6sHt37VO/A56QkJf0jSU+SSUYHSoMdKKkVoSQlKUlJSlKSkpSkJCUpSUlKUpKSlPQfSZ75E5qmA+oJ' +
    'KgAA',
);

/** The same cut out of 8192 x 6104, 50,003,968 pixels: only the tile is over the limit, the photo says 64 x 64. */
export const TILE_OVER_LIMIT_HEIC = unpack(
  'H4sIAAAAAAACE+3WTWgTQRQH8P/MxmaLUS9qY08VBRtt1RyE4kGDydmDQhEP1bofzUg2GdYlUBFZUdCeRfGgGKvUg6KCn4iBCIIi3kT8PKgXEXMIaCVgIbKbVIhHwScuM8zuzr5h58e8nV0GQNL2JmXeEgYA' +
    'OMJOt9vMdyxvHO2yMm8W3E4bUhgefiuLpfCcsMUADIlCKRwuB/AwwgBWAZAA79xdBVIbAIwIUbTDJ4OeZaJoW7wzzoQrTHQFOZAvG+mg+VhIVwKYEdIoASjny0aWaUHoRjjc/Qbm5ppNYIlWAUNfhiVYqxXT' +
    'AQ3nnwRnVE+d6b0AhrXbGOvuqDHo2GOdHhWrnzaW1/wg6gOJY9NgiOfYQ/fWvgyApeKAtNopGADQ96o7hkznWCGkM59MDsY0cH4kmFK/cC17PommcCbAwIJ5prKOOe6Fyfs1TGrdILvWW9m7dfjH3eLrm2PV' +
    'g7NfXl4fq+6+vf/FldFzm73Pzy9v/7PLzOwb+aChT+rybTjZv1/5jumpdP3rHRoNWPP+5KYCFaaB9x+nw6Bp6yk13PMJuYUnCLGdNUKsRbgev9NZPYforEW76KzkRjpreIDOymborBKhdZHwL/WBzmKr6Kij' +
    'dNQnMoofpqM+0m0BttBRZLOKkW3ZYu+opAUmmVSnknqGyKSzZNI3KilOtsrjOTLpEpn0iEx6RibVI5g9uu+pGcH3pCQl/SNJT5JJgxGURiIoqRWhJCUpSUlKUpKSlKQkJSlJSUpSkpKU9B9J0atT/k8xSeTO' +
    '2yoAAA==',
);

/** A copy with some bytes replaced in the first box of a kind, `at` bytes after its name. */
function changed(heic: Buffer, box: string, at: number, bytes: Buffer): Buffer {
  const copy = Buffer.from(heic);
  bytes.copy(copy, copy.indexOf(box, 0, 'latin1') + 4 + at);
  return copy;
}

/** The photo with a counter-clockwise turn of so many quarters. */
export const turnedHeic = (heic: Buffer, quarters: number): Buffer => changed(heic, 'irot', 0, Buffer.from([quarters]));

/** The photo mirrored in place of its turn: 0 swaps above and below, 1 left and right. */
export const mirroredHeic = (heic: Buffer, axis: 0 | 1): Buffer => {
  const copy = changed(heic, 'irot', 0, Buffer.from([axis]));
  copy.write('imir', copy.indexOf('irot', 0, 'latin1'), 'latin1');
  return copy;
};

/** The photo with a header that claims another size; the picture data stays. */
export function claimingSize(heic: Buffer, width: number, height: number): Buffer {
  const size = Buffer.alloc(8);
  size.writeUInt32BE(width, 0);
  size.writeUInt32BE(height, 4);
  // After one byte of version and three of flags.
  return changed(heic, 'ispe', 4, size);
}

/** The photo with an empty box at its end that brings the file to `bytes`. */
export function padded(heic: Buffer, bytes: number): Buffer {
  const box = Buffer.alloc(bytes - heic.length);
  box.writeUInt32BE(box.length, 0);
  box.write('free', 4, 'latin1');
  return Buffer.concat([heic, box]);
}

/**
 * A photo whose last tile is 41 MB of filler and whose crop lies outside the picture, which shows only after the tiles
 * are decoded. On the way there the decoder asks for more memory than it may have, then for less, and gets that.
 */
export function damagedAfterFiller(): Buffer {
  const MB = 1024 * 1024;
  const photo = CROPPED_HEIC_48_MP;
  const lastTile = 401;
  /** A part of a tile: its length and a kind that decoders skip. */
  const part = (bytes: number): Buffer => {
    const filler = Buffer.alloc(bytes);
    filler.writeUInt32BE(bytes - 4, 0);
    filler.write('free', 4, 'latin1');
    return filler;
  };
  const file = Buffer.concat([photo, part(4 * MB), part(37 * MB)]);
  const place = Buffer.alloc(8);
  place.writeUInt32BE(photo.length - lastTile, 0);
  place.writeUInt32BE(lastTile, 4);
  file.writeUInt32BE(lastTile + 41 * MB, file.indexOf(place) + 4);
  // How far the middle of the crop is from the middle of the picture, after its width and height as fractions.
  const offset = Buffer.alloc(4);
  offset.writeUInt32BE(90_000);
  return changed(file, 'clap', 16, offset);
}

const FIELDS = new Map([['1,0,0', 'red'], ['0,1,0', 'green'], ['0,0,1', 'blue'], ['1,1,1', 'white']]);

/**
 * What a JPEG shows: its size and the colour of its four quarters, above left, above right, below left, below right. A
 * quarter has a colour only when it has it from its outer corner to the middle of the picture.
 */
export function shownIn(jpeg: Uint8Array): { width: number; height: number; quarters: string[] } {
  const { width, height, ...picture } = decodeJpeg(jpeg);
  const colour = (x: number, y: number): string => FIELDS.get(picture.at(x, y).map((value) => (value > 200 ? 1 : value < 55 ? 0 : '?')).join()) ?? 'mixed';
  const ends = (length: number): [number, number][] => [[1, length / 2 - 5], [length - 2, length / 2 + 4]];
  const quarters = ends(height).flatMap(([outerY, innerY]) =>
    ends(width).map(([outerX, innerX]) => [...new Set([colour(outerX, outerY), colour(innerX, innerY), colour(outerX, innerY), colour(innerX, outerY)])].join('/')),
  );
  return { width, height, quarters };
}
