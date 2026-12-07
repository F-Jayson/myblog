package com.fjayson.auth;

import java.awt.BasicStroke;
import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.geom.QuadCurve2D;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.List;
import javax.imageio.ImageIO;

final class RegistrationCaptcha {
    static final String LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ";
    static final String DIGITS = "23456789";
    private static final String GLYPHS = LETTERS + DIGITS;
    private static final int TILE = 40;
    private static final SecureRandom RANDOM = new SecureRandom();

    static String code() {
        int digitCount = 2 + RANDOM.nextInt(3);
        List<Character> mixed = new ArrayList<>(6);
        for (int index = 0; index < 6; index++) {
            String alphabet = index < digitCount ? DIGITS : LETTERS;
            mixed.add(alphabet.charAt(RANDOM.nextInt(alphabet.length())));
        }
        Collections.shuffle(mixed, RANDOM);
        StringBuilder code = new StringBuilder(6);
        mixed.forEach(code::append);
        return code.toString();
    }

    private static final class Atlas {
        private static final BufferedImage IMAGE = read();

        private static BufferedImage read() {
            try (var source = RegistrationCaptcha.class.getResourceAsStream("/captcha/glyphs.png")) {
                if (source == null) throw new IOException("Missing registration CAPTCHA glyphs");
                BufferedImage image = ImageIO.read(source);
                if (image == null || image.getWidth() != TILE * GLYPHS.length() || image.getHeight() != TILE) {
                    throw new IOException("Invalid registration CAPTCHA glyph atlas");
                }
                return image;
            } catch (IOException error) {
                throw new IllegalStateException(error);
            }
        }
    }

    static String image(String code) {
        int width = 256;
        int height = 60;
        BufferedImage result = new BufferedImage(width, height, BufferedImage.TYPE_INT_RGB);
        BufferedImage text = new BufferedImage(width, height, BufferedImage.TYPE_INT_ARGB);
        Graphics2D canvas = result.createGraphics();
        Graphics2D ink = text.createGraphics();
        try {
            canvas.setColor(new Color(231, 240, 235));
            canvas.fillRect(0, 0, width, height);
            canvas.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
            ink.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
            for (int index = 0; index < 170; index++) {
                canvas.setColor(new Color(64, 117, 101, 25 + RANDOM.nextInt(55)));
                canvas.fillOval(RANDOM.nextInt(width), RANDOM.nextInt(height), 1 + RANDOM.nextInt(3), 2);
            }
            canvas.setColor(new Color(78, 133, 113, 65));
            for (int row = 2; row < height; row += 8) {
                canvas.draw(new QuadCurve2D.Double(0, row, width / 2.0, row + RANDOM.nextInt(24) - 12, width, row));
            }
            for (int index = 0; index < code.length(); index++) {
                int glyph = GLYPHS.indexOf(code.charAt(index));
                Graphics2D letter = (Graphics2D) ink.create();
                try {
                    letter.translate(9 + index * 39 + RANDOM.nextInt(7) - 3, 6 + RANDOM.nextInt(9));
                    letter.rotate(Math.toRadians(RANDOM.nextInt(37) - 18), TILE / 2.0, TILE / 2.0);
                    letter.shear(RANDOM.nextDouble(-0.13, 0.14), 0);
                    letter.scale(RANDOM.nextDouble(0.90, 1.13), RANDOM.nextDouble(0.92, 1.10));
                    letter.drawImage(Atlas.IMAGE.getSubimage(glyph * TILE, 0, TILE, TILE), 0, 0, null);
                } finally {
                    letter.dispose();
                }
            }
            double phase = RANDOM.nextDouble(2 * Math.PI);
            for (int row = 0; row < height; row++) {
                int shift = (int) Math.round(3.2 * Math.sin(row / 8.5 + phase));
                canvas.drawImage(text, shift, row, width + shift, row + 1, 0, row, width, row + 1, null);
            }
            canvas.setStroke(new BasicStroke(1.4f));
            for (int index = 0; index < 5; index++) {
                canvas.setColor(new Color(40, 91, 77, 85 + RANDOM.nextInt(45)));
                canvas.draw(new QuadCurve2D.Double(RANDOM.nextInt(48), RANDOM.nextInt(height), width / 2.0,
                        RANDOM.nextInt(height), 210 + RANDOM.nextInt(46), RANDOM.nextInt(height)));
            }
        } finally {
            ink.dispose();
            canvas.dispose();
        }
        try (ByteArrayOutputStream buffer = new ByteArrayOutputStream()) {
            ImageIO.write(result, "png", buffer);
            return "data:image/png;base64," + Base64.getEncoder().encodeToString(buffer.toByteArray());
        } catch (IOException error) {
            throw new IllegalStateException("Unable to render registration CAPTCHA", error);
        }
    }

    private RegistrationCaptcha() {}
}
