import React, { useState, useRef, useEffect } from 'react';
import ReactDOM from 'react-dom/client';
import { GoogleGenAI, Type } from "@google/genai";
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';

interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface IdentifiedObject {
  name: string;
  boundingBox: BoundingBox;
}

const App = () => {
  // Media state
  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [mediaType, setMediaType] = useState<'image' | 'video' | null>(null);
  const [capturedFrameUrl, setCapturedFrameUrl] = useState<string | null>(null);

  // Video state for custom seek bar
  const [videoProgress, setVideoProgress] = useState<number>(0);
  const [videoDuration, setVideoDuration] = useState<number>(0);

  const [identifiedObjects, setIdentifiedObjects] = useState<IdentifiedObject[]>([]);
  const [selectedObject, setSelectedObject] = useState<IdentifiedObject | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [isDownloading, setIsDownloading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  
  // State for image highlight scaling
  const [imageDimensions, setImageDimensions] = useState<{
    width: number;
    height: number;
    naturalWidth: number;
    naturalHeight: number;
  } | null>(null);


  // Camera state
  const [showCamera, setShowCamera] = useState<boolean>(false);
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [capturedImage, setCapturedImage] = useState<string | null>(null);
  const [zoomLevel, setZoomLevel] = useState<number>(1);
  const [zoomCapabilities, setZoomCapabilities] = useState<{ min: number; max: number; step: number; } | null>(null);
  const cameraVideoRef = useRef<HTMLVideoElement>(null);
  const previewVideoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);

  // Effect to manage the camera stream's lifecycle
  useEffect(() => {
    if (showCamera && cameraStream && cameraVideoRef.current) {
      if (cameraVideoRef.current.srcObject !== cameraStream) {
        cameraVideoRef.current.srcObject = cameraStream;
      }
    }

    // Cleanup: stop camera stream when the stream object changes or the component unmounts.
    return () => {
      if (cameraStream) {
        cameraStream.getTracks().forEach(track => track.stop());
      }
    };
  }, [showCamera, cameraStream]);

  // Effect to apply zoom changes
  useEffect(() => {
    if (cameraStream && zoomCapabilities) {
        const [videoTrack] = cameraStream.getVideoTracks();
        if (videoTrack) {
            videoTrack.applyConstraints({
                advanced: [{ zoom: zoomLevel }]
            }).catch(e => console.error("Failed to apply zoom", e));
        }
    }
  }, [zoomLevel, cameraStream, zoomCapabilities]);


  // Effect to handle object URL cleanup for videos
  useEffect(() => {
    return () => {
      if (previewUrl && previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  // Effect to recalculate image dimensions for highlighting on window resize
  useEffect(() => {
    const handleResize = () => {
        if (imageRef.current) {
            handleImageLoad();
        }
    };
    window.addEventListener('resize', handleResize);
    return () => {
        window.removeEventListener('resize', handleResize);
    };
  }, []);

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    if (event.target.files && event.target.files[0]) {
      const file = event.target.files[0];
      processNewFile(file);
    }
  };

  const processNewFile = (file: File) => {
    setMediaFile(file);
    setIdentifiedObjects([]);
    setSelectedObject(null);
    setImageDimensions(null);
    setError(null);
    setCapturedFrameUrl(null);
    setVideoProgress(0);
    setVideoDuration(0);

    if (previewUrl && previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(previewUrl);
    }

    if (file.type.startsWith('image/')) {
        setMediaType('image');
        const reader = new FileReader();
        reader.onloadend = () => {
            setPreviewUrl(reader.result as string);
        };
        reader.readAsDataURL(file);
    } else if (file.type.startsWith('video/')) {
        setMediaType('video');
        setPreviewUrl(URL.createObjectURL(file));
    }
  };

  const fileToGenerativePart = async (file: File) => {
    const base64EncodedDataPromise = new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        if (typeof reader.result === 'string') {
          resolve(reader.result.split(',')[1]);
        }
      };
      reader.readAsDataURL(file);
    });
    return {
      inlineData: { data: await base64EncodedDataPromise, mimeType: file.type },
    };
  };

  const identifyObjects = async () => {
    if (!mediaFile) {
      setError("Please select an image or video first.");
      return;
    }

    setLoading(true);
    setError(null);
    setIdentifiedObjects([]);
    setSelectedObject(null);
    setImageDimensions(null);

    try {
      let fileToProcess: File = mediaFile;

      if (mediaType === 'video') {
        const videoElement = previewVideoRef.current;
        if (videoElement) {
            if (videoElement.readyState < 1) {
                await new Promise(resolve => {
                    videoElement.onloadeddata = resolve;
                });
            }

            const canvas = document.createElement('canvas');
            canvas.width = videoElement.videoWidth;
            canvas.height = videoElement.videoHeight;
            const context = canvas.getContext('2d');
            if (!context) throw new Error("Could not get canvas context");
            
            context.drawImage(videoElement, 0, 0, canvas.width, canvas.height);
            const frameDataUrl = canvas.toDataURL('image/jpeg');
            
            setCapturedFrameUrl(frameDataUrl);
            
            fileToProcess = dataURLtoFile(frameDataUrl, `frame-${Date.now()}.jpg`);
        } else {
            throw new Error("Video element reference is not available.");
        }
      }

      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY! });
      const imagePart = await fileToGenerativePart(fileToProcess);

      const response = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: {
            parts: [
                imagePart,
                { text: "For each distinct object in this image, provide its name and a bounding box. The bounding box should have x, y, width, and height in pixels relative to the image's original dimensions. The origin (0,0) is the top-left corner. Respond with only a JSON object containing a list of items and their bounding boxes." }
            ]
        },
        config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                items: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      name: { type: Type.STRING },
                      boundingBox: {
                        type: Type.OBJECT,
                        properties: {
                          x: { type: Type.NUMBER },
                          y: { type: Type.NUMBER },
                          width: { type: Type.NUMBER },
                          height: { type: Type.NUMBER }
                        },
                        required: ["x", "y", "width", "height"]
                      }
                    },
                    required: ["name", "boundingBox"]
                  }
                }
              }
            }
        }
      });
      
      const jsonResponse = JSON.parse(response.text);
      if (jsonResponse.items && Array.isArray(jsonResponse.items)) {
          setIdentifiedObjects(jsonResponse.items);
      } else {
          setError("Could not parse the list of objects from the response.");
      }

    } catch (err) {
      setError(err instanceof Error ? err.message : "An unknown error occurred.");
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleSelectAnotherFrame = () => {
    setCapturedFrameUrl(null);
    setIdentifiedObjects([]);
    setSelectedObject(null);
    setImageDimensions(null);
    setError(null);
  };

  const handleDownloadPdf = async () => {
    const downloadArea = document.getElementById('download-area');
    if (!downloadArea) {
      setError("Could not find content to download.");
      return;
    }

    setIsDownloading(true);
    setSelectedObject(null); // Hide highlight before download
    setError(null);

    try {
      await new Promise(resolve => setTimeout(resolve, 100)); // wait for re-render
      const canvas = await html2canvas(downloadArea, {
        backgroundColor: '#1e1e1e',
        scale: 2
      });
      const imgData = canvas.toDataURL('image/png');
      
      const pdf = new jsPDF({
        orientation: 'p',
        unit: 'px',
        format: [canvas.width, canvas.height]
      });

      pdf.addImage(imgData, 'PNG', 0, 0, canvas.width, canvas.height);
      pdf.save('object-identification-report.pdf');
    } catch (err) {
      setError("Failed to generate PDF.");
      console.error(err);
    } finally {
      setIsDownloading(false);
    }
  };

  // --- Video Seek Handlers ---
  const formatTime = (timeInSeconds: number): string => {
    if (isNaN(timeInSeconds) || timeInSeconds < 0) return '00:00';
    const minutes = Math.floor(timeInSeconds / 60);
    const seconds = Math.floor(timeInSeconds % 60);
    return `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
  };

  const handleMetadataLoaded = () => {
    if (previewVideoRef.current) {
        setVideoDuration(previewVideoRef.current.duration);
    }
  };

  const handleTimeUpdate = () => {
      if (previewVideoRef.current) {
          setVideoProgress(previewVideoRef.current.currentTime);
      }
  };

  const handleSeek = (event: React.ChangeEvent<HTMLInputElement>) => {
      if (previewVideoRef.current) {
          const time = Number(event.target.value);
          previewVideoRef.current.currentTime = time;
          setVideoProgress(time);
      }
  };

  // --- Camera Handlers ---
  const startCamera = async () => {
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        
        const [videoTrack] = stream.getVideoTracks();
        // @ts-ignore
        if (videoTrack.getCapabilities().zoom) {
            // @ts-ignore
            const capabilities = videoTrack.getCapabilities().zoom;
            setZoomCapabilities({
                min: capabilities.min,
                max: capabilities.max,
                step: capabilities.step,
            });
            setZoomLevel(capabilities.min);
        } else {
            setZoomCapabilities(null);
        }

        setCapturedImage(null);
        setCameraStream(stream);
        setShowCamera(true);
      } catch (err) {
        console.error("Error accessing camera: ", err);
        setError("Could not access camera. Please check permissions.");
      }
    } else {
      setError("Your browser does not support camera access.");
    }
  };

  const closeCamera = () => {
    setShowCamera(false);
    setCameraStream(null);
    setCapturedImage(null);
    setZoomCapabilities(null);
    setZoomLevel(1);
  };

  const takePhoto = () => {
    if (cameraVideoRef.current && canvasRef.current) {
      const video = cameraVideoRef.current;
      const canvas = canvasRef.current;
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const context = canvas.getContext('2d');
      if (context) {
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg');
        setCapturedImage(dataUrl);
        setCameraStream(null);
      }
    }
  };
  
  const dataURLtoFile = (dataurl: string, filename: string): File => {
    if (!dataurl || !dataurl.startsWith('data:')) {
        throw new Error('Invalid data URL format. Expected "data:..."');
    }

    const arr = dataurl.split(',');
    if (arr.length < 2) {
      if (dataurl === 'data:,') {
         throw new Error('Cannot process an empty image.');
      }
      throw new Error('Invalid data URL: malformed structure.');
    }

    const metaPart = arr[0];
    const dataPart = arr[1];

    const mimeMatch = metaPart.match(/:(.*?)(;|$)/);
    if (!mimeMatch || !mimeMatch[1]) {
      throw new Error('Invalid data URL: could not extract MIME type.');
    }
    const mime = mimeMatch[1];
    
    if (!dataPart) {
        throw new Error('Cannot process an empty image.');
    }

    try {
      const bstr = atob(dataPart);
      let n = bstr.length;
      const u8arr = new Uint8Array(n);
      while (n--) {
        u8arr[n] = bstr.charCodeAt(n);
      }
      return new File([u8arr], filename, { type: mime });
    } catch (error) {
      console.error('Base64 decoding failed:', error);
      throw new Error('Invalid data URL: base64 decoding failed. The data may be corrupted.');
    }
  };

  const usePhoto = () => {
    if (capturedImage) {
      try {
        const file = dataURLtoFile(capturedImage, `capture-${new Date().toISOString()}.jpg`);
        processNewFile(file);
        closeCamera();
      } catch (err) {
        const message = err instanceof Error ? err.message : "An unknown error occurred while using the photo.";
        setError(message);
        console.error(err);
        // If photo is invalid, we shouldn't keep it. Go back to camera.
        setCapturedImage(null);
        startCamera();
      }
    }
  };

  const retakePhoto = () => {
    startCamera();
  };

  const handleZoomChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setZoomLevel(Number(event.target.value));
  };
  
  // --- Object Highlighting Handlers ---
  const handleImageLoad = () => {
    if (imageRef.current) {
        const { offsetWidth, offsetHeight, naturalWidth, naturalHeight } = imageRef.current;
        setImageDimensions({
            width: offsetWidth,
            height: offsetHeight,
            naturalWidth,
            naturalHeight
        });
    }
  };

  const handleObjectClick = (object: IdentifiedObject) => {
    if (selectedObject && selectedObject.name === object.name) {
        setSelectedObject(null); // Deselect if clicking the same one
    } else {
        setSelectedObject(object);
    }
  };

  const getHighlightStyle = (): React.CSSProperties => {
    if (!selectedObject || !imageDimensions) return { display: 'none' };

    const { boundingBox } = selectedObject;
    const { width, height, naturalWidth, naturalHeight } = imageDimensions;

    const scaleX = width / naturalWidth;
    const scaleY = height / naturalHeight;

    return {
        left: `${boundingBox.x * scaleX}px`,
        top: `${boundingBox.y * scaleY}px`,
        width: `${boundingBox.width * scaleX}px`,
        height: `${boundingBox.height * scaleY}px`,
    };
  };


  const CameraModal = () => (
    <div className="camera-modal">
      <div className="camera-viewport">
        {capturedImage ? (
          <img src={capturedImage} alt="Captured" className="camera-preview" />
        ) : (
          <video ref={cameraVideoRef} autoPlay playsInline className="camera-feed"></video>
        )}
        <canvas ref={canvasRef} style={{ display: 'none' }}></canvas>
      </div>
      <div className="camera-controls">
        {zoomCapabilities && !capturedImage && (
            <div className="zoom-slider-container">
                <svg xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" fill="currentColor"><path d="M200-440v-80h560v80H200Z"/></svg>
                <input
                    type="range"
                    min={zoomCapabilities.min}
                    max={zoomCapabilities.max}
                    step={zoomCapabilities.step}
                    value={zoomLevel}
                    onChange={handleZoomChange}
                    className="zoom-slider"
                    aria-label="Camera zoom slider"
                />
                <svg xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" fill="currentColor"><path d="M440-440H200v-80h240v-240h80v240h240v80H520v240h-80v-240Z"/></svg>
            </div>
        )}
        <div className="camera-button-group">
            {capturedImage ? (
            <>
                <button onClick={retakePhoto} className="camera-button">Retake</button>
                <button onClick={usePhoto} className="camera-button primary">Use Photo</button>
            </>
            ) : (
            <button onClick={takePhoto} className="camera-button capture-button" aria-label="Take Photo"></button>
            )}
        </div>
        <button onClick={closeCamera} className="camera-button close-button">Close</button>
      </div>
    </div>
  );
  
  const analyzeButtonText = loading 
    ? 'Analyzing...' 
    : (mediaType === 'video' ? 'Analyze Selected Frame' : 'Analyze Media');

  return (
    <>
      {showCamera && <CameraModal />}
      <div className="container">
        <h1>Object Identifier</h1>
        
        <div className="upload-section">
          <label htmlFor="file-upload" className="file-label">
            <svg xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" fill="currentColor"><path d="M240-80q-33 0-56.5-23.5T160-160v-640q0-33 23.5-56.5T240-880h320l240 240v480q0 33-23.5 56.5T720-80H240Zm280-520v-200H240v640h480v-440H520Z"/></svg>
            {mediaFile ? 'Change Media' : 'Select Media'}
          </label>
          <input id="file-upload" type="file" accept="image/*,video/*" onChange={handleFileChange} className="file-input" />
          <button onClick={startCamera} className="file-label">
            <svg xmlns="http://www.w3.org/2000/svg" height="24px" viewBox="0 -960 960 960" width="24px" fill="currentColor"><path d="M480-240q-100 0-170-70t-70-170q0-100 70-170t170-70q100 0 170 70t70 170q0 100-70 170t-170 70Zm0-80q67 0 113.5-46.5T640-480q0-67-46.5-113.5T480-640q-67 0-113.5 46.5T320-480q0 67 46.5 113.5T480-320Zm0 240q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480q0 83-31.5-156T763-197q-54 54-127 85.5T480-80Z"/></svg>
            Capture Image
          </button>
        </div>

        <div className="button-group">
          {mediaType === 'video' && capturedFrameUrl ? (
            <button onClick={handleSelectAnotherFrame} className="action-button">
              Select Another Frame
            </button>
          ) : (
            <button onClick={identifyObjects} disabled={!mediaFile || loading} className="action-button">
              {analyzeButtonText}
            </button>
          )}

          {identifiedObjects.length > 0 && (
            <button onClick={handleDownloadPdf} disabled={isDownloading} className="download-button">
              {isDownloading ? 'Downloading...' : 'Download PDF'}
            </button>
          )}
        </div>

        {loading && <div className="loading-indicator">Analyzing... Please wait.</div>}
        {error && <div className="error-message">{error}</div>}

        <div id="download-area">
          {((mediaType === 'image' && previewUrl) || (mediaType === 'video' && capturedFrameUrl)) && (
            <div className="image-container">
              {mediaType === 'image' && previewUrl && (
                  <img
                      ref={imageRef}
                      src={previewUrl}
                      alt="Preview"
                      className="image-preview"
                      onLoad={handleImageLoad}
                  />
              )}
              {mediaType === 'video' && capturedFrameUrl && (
                  <img
                      ref={imageRef}
                      src={capturedFrameUrl}
                      alt="Captured frame"
                      className="image-preview"
                      onLoad={handleImageLoad}
                  />
              )}
              {imageDimensions && identifiedObjects.map((obj, index) => {
                  const scaleX = imageDimensions.width / imageDimensions.naturalWidth;
                  const scaleY = imageDimensions.height / imageDimensions.naturalHeight;
                  const style = {
                      left: `${obj.boundingBox.x * scaleX}px`,
                      top: `${obj.boundingBox.y * scaleY}px`,
                  };
                  return (
                      <div
                          key={index}
                          className={`object-marker ${selectedObject?.name === obj.name ? 'selected' : ''}`}
                          style={style}
                          onClick={() => handleObjectClick(obj)}
                          title={obj.name}
                          aria-label={`Marker for ${obj.name}`}
                      >
                          {index + 1}
                      </div>
                  );
              })}
              {selectedObject && imageDimensions && (
                <div className="highlight-box" style={getHighlightStyle()}></div>
              )}
            </div>
          )}

          {mediaType === 'video' && !capturedFrameUrl && previewUrl && (
            <div className="video-container">
                <video 
                    ref={previewVideoRef} 
                    src={previewUrl} 
                    controls 
                    className="image-preview" 
                    key={previewUrl}
                    onLoadedMetadata={handleMetadataLoaded}
                    onTimeUpdate={handleTimeUpdate}
                ></video>
                <div className="seek-slider-container">
                    <input
                        type="range"
                        min="0"
                        max={videoDuration || 0}
                        value={videoProgress}
                        onChange={handleSeek}
                        className="seek-slider"
                        aria-label="Video seek slider"
                    />
                    <span className="time-display">
                        {formatTime(videoProgress)} / {formatTime(videoDuration)}
                    </span>
                </div>
            </div>
          )}
          
          {identifiedObjects.length > 0 && (
            <div className="results-section">
              <h2>Identified Objects:</h2>
              <ol className="results-list">
                {identifiedObjects.map((item, index) => (
                  <li 
                    key={index} 
                    onClick={() => handleObjectClick(item)}
                    className={selectedObject?.name === item.name ? 'selected' : ''}
                    >
                      {item.name}
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      </div>
    </>
  );
};

const root = ReactDOM.createRoot(document.getElementById('root')!);
root.render(<App />);